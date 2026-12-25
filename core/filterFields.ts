import { PluginDefinition, StatWidget } from './types';
import { RESERVED_FIELD_NAMES } from './customPluginStore';
import { CONDITION_FIELD, ConditionPart, conditionPartField, conditionPartsFor, conditionScale, gradeOptions } from './copyCondition';
import { ExtraFieldConfig, FilterableField, filterParam, getExtraFields, isFilterable } from './pluginExtraFields';

/**
 * Which filters the collection page offers once a type is selected.
 *
 * Three sources feed the filter bar: the core's own controls (decade, genre, style,
 * platform, creator), the plugin's own fields that have a fixed set of values (a
 * reading status, a boxset flag), and the collection's user-defined fields. A
 * collection may switch any of them on or off per plugin in
 * settings.pluginCustomization[pluginId].filters, a map of filter id to boolean.
 *
 * Only deviations from the default are stored, so a key that is absent keeps the
 * filter where it always was: core controls and user-defined fields on, the plugin's
 * own fields off unless it lists them in `defaultFilters`. A field declared later therefore shows up on its own, as it did
 * before this setting existed.
 *
 * The page showing every type at once is left alone: its filters span all plugins,
 * so no single plugin's choice applies to them.
 */

export type FilterSource = 'core' | 'native' | 'extra';

export interface FilterCandidate {
  id: string;
  label: string;
  source: FilterSource;
  defaultOn: boolean;
  // The field behind a native or user-defined filter, ready for the query builder.
  field?: FilterableField;
  // The part a condition filter is about, which its label names ("Condition: {{part}}").
  labelPart?: string;
}

// Namespaced, so a plugin field that happens to be called "style" or "decade" cannot
// be mistaken for the core control.
const CORE_PREFIX = 'core:';

export const CORE_FILTER_IDS = {
  decade: `${CORE_PREFIX}decade`,
  genre: `${CORE_PREFIX}genre`,
  style: `${CORE_PREFIX}style`,
  platform: `${CORE_PREFIX}platform`,
  creator: `${CORE_PREFIX}creator`
} as const;

// Types a plugin's own field may be filtered on. A select or a boolean offers its own
// values; a word or a list of words (a label, a country, a pressing plant) offers the
// values the collection holds, as a user-defined text field already did. Long text is
// left out: a paragraph is never something to pick from a list.
const NATIVE_FILTER_TYPES = new Set(['select', 'boolean', 'tags', 'text']);

// Plugin fields already covered by a core control (the format chips, the platform
// menu), which a second control would only duplicate.
const CORE_COVERED_FIELDS = new Set(['platform']);

function nativeFilterFields(plugin: PluginDefinition): FilterableField[] {
  const stored = plugin.storedFields || {};
  const out: FilterableField[] = [];
  for (const f of plugin.formFields || []) {
    if (f.extraField || !NATIVE_FILTER_TYPES.has(f.type)) continue;
    // A plain field named "condition" is one a plugin written by hand had first: the core's
    // is of a type of its own, and gets a filter per part below.
    if ((RESERVED_FIELD_NAMES.has(f.name) && f.name !== CONDITION_FIELD) || CORE_COVERED_FIELDS.has(f.name)) continue;
    if (f.name === plugin.creatorField || f.name === plugin.externalIdField) continue;
    if (f.type === 'select' && !(f.options || []).some(o => o.value !== '')) continue;
    out.push({
      name: f.name,
      label: f.label,
      type: f.type as 'select' | 'boolean' | 'tags' | 'text',
      options: (f.options || []).filter(o => o.value !== '').map(o => ({ value: o.value, label: o.label })),
      // What an item without a stored value is shown as (a book nobody marked is "to
      // read"), so the filter can count those items under it too.
      default: (stored[f.name]?.default as string | undefined) ?? f.default,
      native: true
    });
  }
  return out;
}

/**
 * Every filter a plugin could show, in the order the bar lays them out. `plugin` must
 * be the bare registry entry: the decorated one already lists the user-defined fields
 * among its own, and they come in through `extraDefs` instead. `parts` are those the
 * collection rates a copy by (conditionPartsFor), each a filter of its own.
 */
export function filterCandidates(plugin: PluginDefinition, extraDefs: ExtraFieldConfig[], parts: ConditionPart[] = conditionPartsFor(null, plugin)): FilterCandidate[] {
  const stored = plugin.storedFields || {};
  const creatorDef = (plugin.formFields || []).find(f => f.name === plugin.creatorField);

  const out: FilterCandidate[] = [
    { id: CORE_FILTER_IDS.decade, label: 'collection.decade_filter', source: 'core', defaultOn: true },
    { id: CORE_FILTER_IDS.genre, label: 'confirm_vinyl.field_genres', source: 'core', defaultOn: true }
  ];
  if (stored.styles) {
    out.push({ id: CORE_FILTER_IDS.style, label: 'collection.styles_filter', source: 'core', defaultOn: true });
  }
  if (stored.platform) {
    out.push({ id: CORE_FILTER_IDS.platform, label: 'collection.platform_filter', source: 'core', defaultOn: true });
  }
  out.push({
    id: CORE_FILTER_IDS.creator,
    label: creatorDef?.label || 'collection.artist_filter',
    source: 'core',
    defaultOn: true
  });

  for (const field of nativeFilterFields(plugin)) {
    out.push({ id: field.name, label: field.label, source: 'native', defaultOn: (plugin.defaultFilters || []).includes(field.name), field });
  }
  const grades = parts.length > 0 ? gradeOptions(conditionScale(plugin), key => key) : [];
  for (const part of parts) {
    const id = conditionPartField(part.id);
    out.push({
      id, label: 'condition.csv_column', labelPart: part.label, source: 'native', defaultOn: false,
      field: { name: id, label: 'condition.csv_column', labelPart: part.label, type: 'select', options: grades, native: true, conditionPart: part.id }
    });
  }
  for (const field of extraDefs.filter(isFilterable)) {
    out.push({ id: field.name, label: field.label, source: 'extra', defaultOn: true, field });
  }
  return out;
}

/** The stored on/off map for a plugin, or an empty one. */
export function filterOverrides(customization: any, pluginId: string): Record<string, boolean> {
  const map = customization?.[pluginId]?.filters;
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

/** Candidates the collection keeps on for this plugin. */
export function activeFilters(candidates: FilterCandidate[], overrides: Record<string, boolean>): FilterCandidate[] {
  return candidates.filter(c => (typeof overrides[c.id] === 'boolean' ? overrides[c.id] : c.defaultOn));
}

/**
 * The map to store from a submission listing the ids left on. Checked against the
 * plugin's own candidates, so a crafted payload cannot name an arbitrary path, and
 * reduced to what differs from the default.
 */
export function sanitizeFilterSelection(candidates: FilterCandidate[], enabledIds: unknown[]): Record<string, boolean> {
  const enabled = new Set(enabledIds.filter(id => typeof id === 'string'));
  const out: Record<string, boolean> = {};
  for (const c of candidates) {
    const on = enabled.has(c.id);
    if (on !== c.defaultOn) out[c.id] = on;
  }
  return out;
}

/**
 * The values of a filter that matches without regard to case or surrounding spaces, one
 * entry per value it would tell apart: "Xbox One" and "xbox one " are one console there,
 * so they are one line in the menu, under the first tidy spelling met.
 */
export function oneSpellingEach(values: any[]): string[] {
  const byKey = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const tidy = value.replace(/\s+/g, ' ').trim();
    const key = tidy.toLowerCase();
    if (tidy && !byKey.has(key)) byKey.set(key, tidy);
  }
  return [...byKey.values()];
}

/**
 * The query of the collection page a stats widget opens (see StatWidget.link), or null
 * when the widget is not a link. Every narrowing goes through a filter this collection
 * shows for the plugin, since the page drops a parameter whose filter is switched off
 * and would then list more than the widget counted. `topValue` is the name a 'top'
 * widget shows.
 */
export function statLinkQuery(
  plugin: PluginDefinition,
  widget: StatWidget,
  settings: any,
  topValue?: string
): Record<string, string> | null {
  const link = widget.link;
  if (!link) return null;
  const shown = activeFilters(
    filterCandidates(plugin, getExtraFields(settings, plugin.id), conditionPartsFor(settings, plugin)),
    filterOverrides(settings?.pluginCustomization, plugin.id)
  );
  const isShown = (id: string) => shown.some(c => c.id === id);

  // The URL parameter that filters on an item field: the field's own filter first, as
  // it matches the exact value, then the core control covering it.
  const paramFor = (field: string): string | null => {
    const own = shown.find(c => c.field?.name === field);
    if (own?.field) return filterParam(own.field);
    if ((field === plugin.creatorField || (plugin.creatorSearchFields || []).includes(field)) && isShown(CORE_FILTER_IDS.creator)) return 'artist';
    if (field === 'genre' && isShown(CORE_FILTER_IDS.genre)) return 'genre';
    if (field === 'platform' && isShown(CORE_FILTER_IDS.platform)) return 'platform';
    return null;
  };

  const query: Record<string, string> = { type: plugin.id };
  if (link.format) query.format = link.format;
  for (const [field, value] of Object.entries(link.where || {})) {
    const param = paramFor(field);
    if (!param) return null;
    query[param] = value;
  }
  if (link.field) {
    if (typeof topValue !== 'string' || !topValue) return null;
    const param = paramFor(link.field);
    if (!param) return null;
    query[param] = topValue;
  }
  return query;
}
