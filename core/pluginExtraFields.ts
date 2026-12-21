import { PluginDefinition, FieldDefinition } from './types';
import { and, blank, contains, eq, filled, Filter, isIn, ne, not, range, some, Sort } from './db/filter';
import { CONDITION_FIELD } from './copyCondition';
import { CustomFieldConfig } from './customPlugin';
import { MAX_COLUMNS } from './rowsField';
import { sanitizeFieldDefault } from './fieldDefaults';
import { RESERVED_FIELD_NAMES, FIELD_NAME_RE, FIELD_TYPES, cleanText, slugify } from './customPluginStore';
import {
  createExtraFieldKey,
  EXTRA_FIELD_KEY_VERSION,
  isManagedExtraFieldKey
} from './extraFieldIdentity';

/**
 * Per-collection user-defined fields added on top of a plugin's own fields, for
 * native (music, lego...) and custom plugins alike. Definitions live in
 * settings.pluginExtraFields[pluginId]; values live in item.extra[name].
 *
 * Why a schemaless bag rather than real schema paths: the definitions are scoped to
 * a collection, while Mongoose discriminators are process-wide. A typed path could
 * not express "Music has a loaned_to field in collection A but not in collection B",
 * and re-registering a discriminator whenever someone edits a field is the riskiest
 * operation in the codebase. The bag decouples the two entirely.
 *
 * Backups need no special handling: values ride inside the item documents (dumped
 * raw) and definitions ride inside the Settings documents.
 */

export type ExtraFieldConfig = CustomFieldConfig & {
  /** Versioned marker distinguishing generated identities from legacy label slugs. */
  keyVersion?: number;
  /** The plugin's own field this one looks like, which the admin chose to keep it beside. */
  keepBeside?: string;
  /** Which field of an outside source this one was created from, so an import finds it again whatever it was renamed to. */
  importKey?: string;
};

export const MAX_EXTRA_FIELDS_PER_PLUGIN = 15;

export type ExtraFieldMap = Record<string, ExtraFieldConfig[]>;

/** Definitions declared for a plugin in the active collection's settings. */
export function getExtraFields(settings: any, pluginId: string): ExtraFieldConfig[] {
  const list = settings?.pluginExtraFields?.[pluginId];
  return Array.isArray(list) ? list : [];
}

/**
 * Names a plugin already uses. An extra field may not shadow one of them: values are
 * flattened onto the view model, so a duplicate would hide the real path.
 */
export function reservedNamesFor(plugin: PluginDefinition): Set<string> {
  const taken = new Set<string>(RESERVED_FIELD_NAMES);
  for (const key of Object.keys(plugin.storedFields || {})) taken.add(key);
  for (const f of plugin.formFields || []) taken.add(f.name);
  if (plugin.creatorField) taken.add(plugin.creatorField);
  if (plugin.externalIdField) taken.add(plugin.externalIdField);
  return taken;
}

/** Lowercased, accents and punctuation dropped: "Signed by" and "signed_by" compare equal. */
function comparableName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export type NativeLookalike = {
  /** The user-defined field's key and label. */
  name: string;
  label: string;
  /** The plugin's own field it looks like, its label still an i18n key. */
  nativeName: string;
  nativeLabel: string;
};

/**
 * User-defined fields that look like one of the plugin's own fields: the same name or
 * label once case, accents and punctuation are ignored. Their keys can no longer
 * collide (see extraFieldIdentity.ts), but a field added by hand before the plugin
 * shipped its own is then filled in twice. Only reported, never changed: keeping both
 * can be deliberate.
 *
 * `labelsFor` gives every reading of a native label key (one per language), since a
 * field may have been named in another language than the one the admin reads.
 */
export function findNativeLookalikes(
  plugin: PluginDefinition,
  defs: ExtraFieldConfig[],
  labelsFor: (key: string) => string[]
): NativeLookalike[] {
  const natives = (plugin.formFields || []).filter(f =>
    !f.extraField && f.type !== 'custom' && f.group !== 'hidden'
  );
  const found: NativeLookalike[] = [];
  for (const def of defs) {
    const wanted = comparableName(def.label);
    if (!wanted) continue;
    const match = natives.find(f =>
      comparableName(f.name) === wanted ||
      labelsFor(f.label).some(l => comparableName(l) === wanted)
    );
    // Kept beside that very field on purpose: not reported again, unless the plugin
    // later ships another field it looks like.
    if (match && def.keepBeside === match.name) continue;
    if (match) found.push({ name: def.name, label: def.label, nativeName: match.name, nativeLabel: match.label });
  }
  return found;
}

/** findNativeLookalikes over every plugin given, keyed by plugin id, leaving out the clean ones. */
export function nativeLookalikesByPlugin(
  settings: any,
  plugins: PluginDefinition[],
  labelsFor: (key: string) => string[]
): Record<string, NativeLookalike[]> {
  const out: Record<string, NativeLookalike[]> = {};
  for (const plugin of plugins) {
    const found = findNativeLookalikes(plugin, getExtraFields(settings, plugin.id), labelsFor);
    if (found.length > 0) out[plugin.id] = found;
  }
  return out;
}

/** Turns stored definitions into form fields the generic views already know how to render. */
export function toFieldDefinitions(defs: ExtraFieldConfig[]): FieldDefinition[] {
  return defs.map(f => {
    const field: FieldDefinition = {
      name: f.name,
      label: f.label,
      type: f.type,
      required: f.required === true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: (f.group || 'metadata') === 'main' ? 'main' : 'metadata',
      extraField: true
    };
    if (f.placeholder) field.placeholder = f.placeholder;
    if (f.default !== undefined) field.default = f.default;
    if (f.type === 'rows') field.columns = (f.options || []).map(o => ({ name: o.value, label: o.label }));
    if (f.type === 'select') {
      // An optional dropdown leads with a blank entry, otherwise a <select> selects its
      // first option on its own and every item saved without touching the field carries
      // a value nobody chose, with no way left to clear it. A required one keeps its
      // first option, which is the only reading of "this always has a value".
      const options = f.options || [];
      field.options = field.required ? options : [{ value: '', label: 'common.no_value' }, ...options];
    }
    return field;
  });
}

/** Definitions + ready-to-render form fields for a plugin, in one call. */
export function extraFieldsFor(settings: any, plugin: PluginDefinition): {
  defs: ExtraFieldConfig[];
  fields: FieldDefinition[];
} {
  const defs = getExtraFields(settings, plugin.id);
  return { defs, fields: toFieldDefinitions(defs) };
}

// Textareas are excluded from filtering: a free-form paragraph is never a useful
// filter criterion and would only clutter the panel.
const FILTERABLE_TYPES = new Set(['text', 'number', 'select', 'boolean', 'tags', 'date']);

// Filters rendered as a value picker rather than a range
const PICKER_TYPES = new Set(['text', 'select', 'tags']);

// Sentinels offered on top of the stored values of a picker filter. Prefixed and
// suffixed so they cannot collide with a real value a user typed in.
export const EXTRA_ANY = '__any__';
export const EXTRA_NONE = '__none__';

/**
 * A field the collection page can filter on. Either a user-defined field, stored in
 * item.extra, or one of the plugin's own fields (`native`), stored on a real schema
 * path. See core/filterFields.ts for which of them a collection shows.
 */
// `conditionPart`: the field is one part of a copy's condition, named by `labelPart`.
export type FilterableField = ExtraFieldConfig & { native?: boolean; conditionPart?: string; labelPart?: string };

// Types the collection search box looks into: the ones holding words. Numbers, dates
// and booleans are reached through their filter instead.
const SEARCHABLE_TYPES = new Set(['text', 'textarea', 'select', 'tags', 'rows']);

/**
 * Alternatives matching the search box against the user-defined fields of every given
 * plugin. A select stores the slug of its option ("16_9" for "16:9"), so it is matched
 * on what people read and type: the labels, mapped back to the values they stand for.
 */
export function extraSearchConditions(settings: any, plugins: PluginDefinition[], text: string): Filter[] {
  const conditions: Filter[] = [];
  const seen = new Set<string>();
  const needle = text.toLocaleLowerCase();
  for (const plugin of plugins) {
    for (const field of getExtraFields(settings, plugin.id)) {
      if (!SEARCHABLE_TYPES.has(field.type)) continue;
      const path = `extra.${field.name}`;
      if (field.type === 'rows') {
        // Each column of each row, reached through the list.
        for (const column of field.options || []) {
          const columnPath = `${path}.${column.value}`;
          if (!seen.has(columnPath)) { seen.add(columnPath); conditions.push(contains(columnPath, text)); }
        }
      } else if (field.type === 'select') {
        const values = (field.options || [])
          .filter(o => o.label.toLocaleLowerCase().includes(needle))
          .map(o => o.value);
        if (values.length > 0) conditions.push(isIn(path, values));
      } else if (!seen.has(path)) {
        // Two plugins may declare the same name: one test on the path covers both
        seen.add(path);
        conditions.push(contains(path, text));
      }
    }
  }
  return conditions;
}

export function isFilterable(field: FilterableField): boolean {
  return FILTERABLE_TYPES.has(field.type);
}

export function isRangeFilter(field: FilterableField): boolean {
  return field.type === 'date' || field.type === 'number';
}

export function isPickerFilter(field: FilterableField): boolean {
  return PICKER_TYPES.has(field.type);
}

/** Query param carrying this field's filter value. Each source has its own prefix, so a
 *  plugin field and a user-defined one can never answer to the same param. */
export function filterParam(field: FilterableField, bound?: 'from' | 'to'): string {
  const prefix = field.native ? 'nf' : 'xf';
  return bound ? `${prefix}_${field.name}_${bound}` : `${prefix}_${field.name}`;
}

/** Where the value lives on an item. */
export function filterPath(field: FilterableField): string {
  return field.native ? field.name : `extra.${field.name}`;
}

function parseDateBound(raw: any, endOfDay: boolean): Date | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const value = new Date(`${raw.trim()}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  return isNaN(value.getTime()) ? null : value;
}

/**
 * Filters for the field filters present in a query string. User-defined
 * names come from the settings and were validated against FIELD_NAME_RE on the way
 * in, and native ones are declared by the plugin itself, so interpolating them into
 * a path is safe.
 */
export function buildExtraFieldConditions(defs: FilterableField[], query: any): Filter[] {
  const conditions: Filter[] = [];

  for (const field of defs) {
    if (!isFilterable(field)) continue;
    const path = filterPath(field);

    if (isRangeFilter(field)) {
      const rawFrom = query[filterParam(field, 'from')];
      const rawTo = query[filterParam(field, 'to')];
      const bounds: { gte?: number | Date; lte?: number | Date } = {};

      if (field.type === 'date') {
        // The upper bound covers the whole day, so "until the 15th" includes the 15th
        const from = parseDateBound(rawFrom, false);
        const to = parseDateBound(rawTo, true);
        if (from) bounds.gte = from;
        if (to) bounds.lte = to;
      } else {
        const from = Number(rawFrom);
        const to = Number(rawTo);
        if (rawFrom !== undefined && rawFrom !== '' && !isNaN(from)) bounds.gte = from;
        if (rawTo !== undefined && rawTo !== '' && !isNaN(to)) bounds.lte = to;
      }

      if (bounds.gte !== undefined || bounds.lte !== undefined) conditions.push(range(path, bounds));
      continue;
    }

    const raw = query[filterParam(field)];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) continue;

    if (field.conditionPart) {
      // One part of the copy's condition: a line of its list, with that grade.
      const rated = (grade: Filter) => some(CONDITION_FIELD, and(eq('part', field.conditionPart!), grade));
      conditions.push(value === EXTRA_NONE ? not(rated(filled('grade')))
        : rated(value === EXTRA_ANY ? filled('grade') : eq('grade', value)));
      continue;
    }

    if (value === EXTRA_ANY) {
      // "Filled in": neither the items predating the field nor the empty strings an
      // emptied input leaves behind.
      conditions.push(filled(path));
      continue;
    }
    if (value === EXTRA_NONE) {
      conditions.push(blank(path));
      continue;
    }

    if (field.type === 'boolean') {
      // Items predating the field have no key at all, so "no" is "not true" rather
      // than an equality test on false.
      conditions.push(value === 'true' ? eq(path, true) : ne(path, true));
    } else if (field.native && typeof field.default === 'string' && field.default && value === field.default) {
      // A plugin field shows its default when nothing is stored (items saved before
      // the field existed, or emptied by an import), so those match its default too.
      conditions.push(isIn(path, [value, null, '']));
    } else {
      // text, select and tags alike: the values offered are the ones actually stored,
      // and an equality test on an array path matches "contains" for tags.
      conditions.push(eq(path, value));
    }
  }

  return conditions;
}

// Sort keys for user-defined fields are namespaced so they can never collide with a
// built-in key (added, title, year, artist) or with each other.
const SORT_PREFIX = 'xf:';

export function extraSortKey(field: ExtraFieldConfig): string {
  return `${SORT_PREFIX}${field.name}`;
}

/** The sort asked for when `sort` targets a user-defined field, null otherwise. */
export function parseExtraSort(sort: string | undefined, defs: ExtraFieldConfig[]): Sort | null {
  if (typeof sort !== 'string' || !sort.startsWith(SORT_PREFIX)) return null;
  const match = sort.match(/^(.*)_(asc|desc)$/);
  if (!match) return null;
  const name = match[1]!.slice(SORT_PREFIX.length);
  if (!defs.some(f => f.name === name)) return null;
  return [{ field: `extra.${name}`, dir: match[2] === 'asc' ? 'asc' : 'desc' }];
}

/**
 * Names declared as a date field somewhere in the given Settings documents, minus any
 * name that is declared with another type elsewhere. Used by the backup restore: JSON
 * has no date type, and item.extra is a Mixed path, so nothing casts those values back
 * on the way in and they would land as strings while fresh saves store real Dates.
 * Mixed types on one path break range queries, so the restore revives them.
 */
export function collectExtraDateFields(settingsDocs: any[]): Set<string> {
  const dates = new Set<string>();
  const others = new Set<string>();
  for (const doc of settingsDocs || []) {
    const map: ExtraFieldMap = doc?.pluginExtraFields || {};
    for (const list of Object.values(map)) {
      if (!Array.isArray(list)) continue;
      for (const f of list) {
        if (!f?.name) continue;
        (f.type === 'date' ? dates : others).add(f.name);
      }
    }
  }
  for (const name of others) dates.delete(name);
  return dates;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** In-place revival of the date-typed values of one item's extra bag. */
export function reviveExtraDates(item: any, dateFields: Set<string>): void {
  const extra = item?.extra;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) || dateFields.size === 0) return;
  for (const name of dateFields) {
    const value = extra[name];
    if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) continue;
    const parsed = new Date(value);
    if (!isNaN(parsed.getTime())) extra[name] = parsed;
  }
}

/**
 * Validates a builder submission for one plugin. Returns the fields to persist, or
 * the i18n keys of what went wrong. Mirrors the custom-plugin field rules so both
 * editors accept exactly the same shapes.
 */
export function sanitizeExtraFields(
  raw: any,
  plugin: PluginDefinition,
  existing: ExtraFieldConfig[] = []
): { fields: ExtraFieldConfig[]; errors: string[] } {
  const errors: string[] = [];
  const fields: ExtraFieldConfig[] = [];
  const taken = reservedNamesFor(plugin);
  const seen = new Set<string>();
  const existingByName = new Map(existing.map(field => [field.name, field]));
  const unavailable = new Set([...taken, ...existingByName.keys()]);

  for (const item of Array.isArray(raw) ? raw.slice(0, MAX_EXTRA_FIELDS_PER_PLUGIN) : []) {
    const label = cleanText(item?.label, 40);
    if (!label) continue; // ignore empty builder rows

    // Only a name already present in Settings identifies an existing field. A crafted
    // client cannot choose the storage key of a new field, and changing the label of an
    // existing one never moves its data.
    const submitted = cleanText(item?.name, 30);
    const previous = existingByName.get(submitted);
    const name = previous
      ? previous.name
      : createExtraFieldKey(new Set([...unavailable, ...seen]));
    if (!FIELD_NAME_RE.test(name)) { errors.push('create_plugin.err_bad_field_name'); continue; }
    if (taken.has(name)) { errors.push('create_plugin.err_reserved_field'); continue; }
    if (seen.has(name)) { errors.push('create_plugin.err_duplicate_field'); continue; }
    seen.add(name);

    const type = FIELD_TYPES.has(item?.type) ? item.type : 'text';
    const field: ExtraFieldConfig = {
      name,
      label,
      type,
      required: item?.required === true || item?.required === 'true',
      group: item?.group === 'main' ? 'main' : 'metadata'
    };
    if (!previous || isManagedExtraFieldKey(previous.name, previous.keyVersion)) {
      field.keyVersion = EXTRA_FIELD_KEY_VERSION;
    }

    const placeholder = cleanText(item?.placeholder, 60);
    if (placeholder) field.placeholder = placeholder;

    // Set by the import that created the field, never by what a form submits.
    if (previous?.importKey) field.importKey = previous.importKey;

    // Only ever one of the plugin's own fields: what the admin agreed to keep it beside.
    const keepBeside = cleanText(item?.keepBeside, 60);
    if (keepBeside && (plugin.formFields || []).some(f => f.name === keepBeside && !f.extraField)) field.keepBeside = keepBeside;

    if (type === 'select' || type === 'rows') {
      const options = (Array.isArray(item?.options) ? item.options.slice(0, type === 'rows' ? MAX_COLUMNS : 20) : [])
        .map((o: any) => {
          const optLabel = cleanText(typeof o === 'string' ? o : o?.label, 40);
          const optValue = slugify(cleanText(typeof o === 'string' ? o : (o?.value || o?.label), 40)).replace(/-/g, '_');
          return optLabel && optValue ? { value: optValue, label: optLabel } : null;
        })
        .filter(Boolean) as { value: string; label: string }[];
      if (options.length === 0) { errors.push(type === 'rows' ? 'create_plugin.err_rows_needs_columns' : 'create_plugin.err_select_needs_options'); continue; }
      field.options = options.filter((o, i) => options.findIndex(x => x.value === o.value) === i);
    }

    const fieldDefault = sanitizeFieldDefault(type, item?.default, field.options);
    if (fieldDefault !== undefined) field.default = fieldDefault;

    fields.push(field);
  }

  return { fields, errors: [...new Set(errors)] };
}
