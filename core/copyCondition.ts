import { FieldDefinition, PluginDefinition } from './types';

/**
 * The condition of a copy, part by part: a record's disc and sleeve, a game's cartridge,
 * box and manual, a board game's box and pieces. Each part is rated on its type's scale
 * or marked missing, and a part left alone says nothing at all.
 *
 * A type declares the parts its copies usually have (`conditionParts`), which are only a
 * starting point: a collection may rename them, drop them or add its own, in
 * settings.pluginCustomization[pluginId].conditionParts. A type with no part at all, by
 * default and in the collection, shows no condition anywhere.
 *
 * Stored on the item as a list of { part, grade }, in the order of the parts, under the
 * core path `condition`, which every type carries (see addConditionField).
 */

export const CONDITION_FIELD = 'condition';
export const MISSING = 'missing';

export type ConditionScale = 'grades' | 'bar';

export interface ConditionPart {
  id: string;
  // A translation key for a type's own part, plain words for one a collection typed.
  label: string;
  // The values of the type's kind field (conditionKindField) the part belongs to: a
  // console has no manual, a game no controllers. Absent: every kind.
  kinds?: string[];
  // Column names a spreadsheet may give the part, besides its label: words, or keys.
  csvAliases?: string[];
  // Its drawing (core/pixelIcons.ts), 'part' when a type names none.
  icon?: string;
}

export interface ConditionGrade {
  part: string;
  grade: string;
}

/**
 * The grades of each scale, best first. `grades` is the record trade's (Goldmine, the one
 * Discogs uses), "Generic" being a sleeve that is not the record's own. `bar` is five
 * steps, for everything without a grading standard of its own.
 */
export const SCALE_GRADES: Record<ConditionScale, string[]> = {
  grades: ['M', 'NM', 'VG+', 'VG', 'G+', 'G', 'F', 'P', 'Generic'],
  bar: ['5', '4', '3', '2', '1']
};

export const MAX_CONDITION_PARTS = 12;
const MAX_LABEL = 40;
const PART_ID = /^[a-z][a-z0-9_]{0,31}$/;

export function conditionScale(plugin: Pick<PluginDefinition, 'conditionScale'>): ConditionScale {
  return plugin.conditionScale === 'grades' ? 'grades' : 'bar';
}

/** A list of parts as stored or posted, kept to what a part can be. */
export function sanitizeConditionParts(raw: unknown): ConditionPart[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const parts: ConditionPart[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = String((entry as any).id || '').trim();
    const label = String((entry as any).label || '').trim().slice(0, MAX_LABEL);
    if (!PART_ID.test(id) || !label || seen.has(id)) continue;
    seen.add(id);
    const kinds = Array.isArray((entry as any).kinds)
      ? [...new Set((entry as any).kinds.map((k: unknown) => String(k).trim()).filter(Boolean))].slice(0, 12) as string[]
      : [];
    parts.push(kinds.length ? { id, label, kinds } : { id, label });
    if (parts.length >= MAX_CONDITION_PARTS) break;
  }
  return parts;
}

/** The parts of a type in one collection: its own choice when it made one, else the type's. */
export function conditionPartsFor(settings: any, plugin: Pick<PluginDefinition, 'id' | 'conditionParts'>): ConditionPart[] {
  const chosen = settings?.pluginCustomization?.[plugin.id]?.conditionParts;
  return Array.isArray(chosen) ? sanitizeConditionParts(chosen) : sanitizeConditionParts(plugin.conditionParts || []);
}

/** The parts an item of this kind has. */
export function partsForKind(parts: ConditionPart[], kind: unknown): ConditionPart[] {
  const value = typeof kind === 'string' ? kind : '';
  return parts.filter(p => !p.kinds || p.kinds.length === 0 || (value ? p.kinds.includes(value) : true));
}

/** What the kind field of an item says, '' when the type has none. */
export function kindOf(plugin: Pick<PluginDefinition, 'conditionKindField' | 'storedFields'>, item: any): string {
  const field = plugin.conditionKindField;
  if (!field) return '';
  const value = item?.[field];
  if (typeof value === 'string' && value) return value;
  const fallback = plugin.storedFields?.[field]?.default;
  return typeof fallback === 'string' ? fallback : '';
}

/**
 * What a form posted (JSON of { part: grade }, or a list of { part, grade }), reduced to
 * the parts given and the grades of the scale, in the order of the parts. Anything else
 * is dropped, so a stale form or a broken script never stores a grade that means nothing.
 */
export function cleanCondition(raw: unknown, parts: ConditionPart[], scale: ConditionScale): ConditionGrade[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return []; }
  }
  const byPart = new Map<string, string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry && typeof entry === 'object') byPart.set(String((entry as any).part), String((entry as any).grade ?? ''));
    }
  } else if (value && typeof value === 'object') {
    for (const [part, grade] of Object.entries(value)) byPart.set(part, String(grade ?? ''));
  }
  const allowed = new Set([...SCALE_GRADES[scale], MISSING]);
  return parts
    .map(p => ({ part: p.id, grade: (byPart.get(p.id) || '').trim() }))
    .filter(entry => allowed.has(entry.grade));
}

/**
 * Whether a stored value is a copy's condition, as opposed to what a no-code plugin's own
 * "Condition" field put there before the core took the name: text, a date, tags, rows.
 */
export function isConditionValue(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry =>
    entry && typeof entry === 'object' && typeof entry.part === 'string' && typeof entry.grade === 'string');
}

/** The stored grades as a map, for the form to start from. */
export function conditionMap(value: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  if (!Array.isArray(value)) return map;
  for (const entry of value) {
    if (entry && typeof entry === 'object' && typeof entry.part === 'string' && typeof entry.grade === 'string') map[entry.part] = entry.grade;
  }
  return map;
}

/** One part of the condition named as a field of its own: a filter, a bulk edit, an import mark. */
export const conditionPartField = (part: string): string => `${CONDITION_FIELD}:${part}`;

/** A stored condition with one part's grade set, or taken out with null; the other parts stay. */
export function withGrade(value: unknown, part: string, grade: string | null, order: string[]): ConditionGrade[] {
  const map = conditionMap(value);
  if (grade) map[part] = grade; else delete map[part];
  const names = [...new Set([...order, ...Object.keys(map)])];
  return names.filter(name => map[name]).map(name => ({ part: name, grade: map[name]! }));
}

/**
 * Whether two stored conditions say the same thing (two copies in different states stay
 * apart). Only the parts given count: a grade the collection no longer shows would keep
 * apart two copies nobody could tell from each other.
 */
export function sameCondition(a: unknown, b: unknown, parts: ConditionPart[]): boolean {
  const left = conditionMap(a);
  const right = conditionMap(b);
  return parts.every(({ id }) => left[id] === right[id]);
}

/**
 * How good a grade is, from 1 (worst) to 5 (best), 0 for a missing part: what the views
 * colour it by, whatever the scale. "Generic" reads as fair: present, but not the original.
 */
export function gradeLevel(grade: string, scale: ConditionScale): number {
  if (grade === MISSING) return 0;
  if (scale === 'bar') {
    const n = parseInt(grade, 10);
    return n >= 1 && n <= 5 ? n : 0;
  }
  const levels: Record<string, number> = { M: 5, NM: 5, 'VG+': 4, VG: 3, 'G+': 2, G: 2, F: 1, P: 1, Generic: 3 };
  return levels[grade] ?? 0;
}

/** The parts of an item with their grades, in order, for a view: only those rated or missing. */
export function conditionRows(parts: ConditionPart[], value: unknown, scale: ConditionScale) {
  const map = conditionMap(value);
  return parts
    .filter(p => map[p.id])
    .map(p => ({ part: p, grade: map[p.id]!, level: gradeLevel(map[p.id]!, scale), missing: map[p.id] === MISSING }));
}

/** The form field every type carries, drawn only where the collection has parts for it. */
export function conditionFormField(): FieldDefinition {
  return {
    name: CONDITION_FIELD,
    label: 'condition.field_label',
    type: 'condition',
    showIn: ['edit', 'confirm', 'manual'],
    group: 'metadata'
  } as FieldDefinition;
}

/**
 * Gives a type the condition path and its form field (registry.register). Every type
 * gets them, a collection being free to give parts to one that declares none.
 */
export function addConditionField(plugin: PluginDefinition): void {
  const stored = plugin.storedFields || (plugin.storedFields = {});
  if (!stored[CONDITION_FIELD]) {
    stored[CONDITION_FIELD] = { type: 'records', fields: { part: { type: 'text' }, grade: { type: 'text' } } } as any;
  }
  const fields = plugin.formFields || (plugin.formFields = []);
  if (!fields.some(f => f.name === CONDITION_FIELD)) fields.push(conditionFormField());
}

/**
 * Whether a type keeps the condition of a copy under that name, rather than a field of its
 * own: a plugin written by hand may have declared one before the core did.
 */
export function hasCopyCondition(plugin: PluginDefinition | undefined): boolean {
  return plugin?.storedFields?.[CONDITION_FIELD]?.type === 'records'
    && (plugin.formFields || []).some(f => f.name === CONDITION_FIELD && f.type === 'condition');
}

/**
 * The rated parts of an item as a view shows them, from a type as the collection has it
 * (the decorated plugin carries the parts on its condition field). Empty for a type with
 * no part, or an item never rated.
 */
export function conditionOf(plugin: PluginDefinition | undefined, item: any) {
  const field = (plugin?.formFields || []).find(f => f.name === CONDITION_FIELD);
  const parts = field?.conditionParts;
  if (!plugin || !Array.isArray(parts) || parts.length === 0) return [];
  // The drawing goes with the part's id, so a part the collection renamed keeps it.
  const iconOf = (id: string) => plugin.conditionIcon?.(id, item)
    || (plugin.conditionParts || []).find(p => p.id === id)?.icon || 'part';
  return conditionRows(partsForKind(parts, kindOf(plugin, item)), item?.[CONDITION_FIELD], conditionScale(plugin))
    .map(row => ({ ...row, icon: iconOf(row.part.id) }));
}

/**
 * The parts an admin submitted for a type (Customize panel): a part keeps its id, a new
 * one gets one made from its label, and the list is stored only when it differs from the
 * type's own (null then, which reads as "the type's parts"). An empty list is kept: it is
 * a collection saying it does not rate this type.
 */
export function partsFromSubmission(raw: unknown, plugin: Pick<PluginDefinition, 'conditionParts'>): ConditionPart[] | null {
  if (!Array.isArray(raw)) return null;
  const used = new Set<string>();
  const drafts = raw.slice(0, MAX_CONDITION_PARTS).map((entry: any) => ({
    id: typeof entry?.id === 'string' ? entry.id.trim() : '',
    label: typeof entry?.label === 'string' ? entry.label.trim() : '',
    kinds: Array.isArray(entry?.kinds) ? entry.kinds : undefined
  })).filter(d => d.label);
  for (const d of drafts) if (PART_ID.test(d.id)) used.add(d.id);
  for (const d of drafts) {
    if (PART_ID.test(d.id)) continue;
    const base = d.label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 24) || 'part';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
    used.add(id);
    d.id = id;
  }
  const parts = sanitizeConditionParts(drafts);
  const defaults = sanitizeConditionParts(plugin.conditionParts || []);
  return JSON.stringify(parts) === JSON.stringify(defaults) ? null : parts;
}

const GRADE_NAMES: Record<string, string> = {
  M: 'Mint (M)', NM: 'Near Mint (NM)', 'VG+': 'Very Good Plus (VG+)', VG: 'Very Good (VG)',
  'G+': 'Good Plus (G+)', G: 'Good (G)', F: 'Fair (F)', P: 'Poor (P)'
};

/** Every grade a part can be given, with the words a spreadsheet shows it by. */
export function gradeOptions(scale: ConditionScale, t?: (key: string) => string): { value: string; label: string }[] {
  const words = (key: string, fallback: string) => (t ? t(key) : fallback);
  return [
    ...SCALE_GRADES[scale].map(value => ({
      value,
      label: value === 'Generic' ? words('condition.grade_generic', 'Generic') : GRADE_NAMES[value] || value
    })),
    { value: MISSING, label: words('condition.missing', 'Missing') }
  ];
}

/**
 * The grade a spreadsheet cell names, undefined when it names none. Compared letter for
 * letter: "VG" and "VG+" are two grades. Discogs' own wording is read too ("Near Mint
 * (NM or M-)", "No Cover"), and "4/5" as a step of the bar.
 */
export function gradeFromCell(raw: string, options: { value: string; label: string }[]): string | undefined {
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  const inside = text.match(/\((m|nm|vg\+|vg|g\+|g|f|p)[ )]/)?.[1];
  const step = text.match(/^([1-5])\s*\/\s*5$/)?.[1];
  const wanted = text === 'no cover' ? MISSING : inside || step || text;
  return options.find(o => o.value.toLowerCase() === wanted || o.label.toLowerCase() === text)?.value;
}
