import { db } from './db';
import { Filter } from './db/filter';
import type { CreatorFieldSource } from './helpers';

/**
 * The items that are one of several copies of the same work: the same normalized title
 * and creator, the pair the unique titles count and the "other formats" block of the
 * item page match on, so the three agree. Unlike that count, the type is part of the
 * key: a film and a book of the same name are not copies of each other.
 *
 * A collection that merges an item added again into its quantity keeps its copies on
 * one item, so an item held more than once counts on its own.
 */

// Lowercased and trimmed, as the unique titles count folds it.
function foldCreator(value: any): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** The key two copies of one work share. */
export function workKey(item: any, plugins: CreatorFieldSource[]): string {
  const plugin = plugins.find(p => p.kind === item.kind || (p.matchesLegacyItems && item.kind === undefined));
  const creator = plugin ? foldCreator(item[plugin.creatorField]) : '';
  return [plugin?.kind ?? item.kind ?? '', item.sort_title ?? '', creator].join('\u0000');
}

/**
 * The ids, among the items given, of those held more than once or sharing their work
 * with another one of them.
 */
export function duplicateIds(items: any[], plugins: CreatorFieldSource[]): string[] {
  const byKey = new Map<string, string[]>();
  const several: string[] = [];
  for (const item of items) {
    if (Number(item.quantity) > 1) several.push(String(item._id));
    const key = workKey(item, plugins);
    const ids = byKey.get(key);
    if (ids) ids.push(String(item._id));
    else byKey.set(key, [String(item._id)]);
  }
  return [...new Set([...several, ...[...byKey.values()].filter(ids => ids.length > 1).flat()])];
}

/** The ids of the items matching `filter` that are owned more than once among them. */
export async function duplicateItemIds(filter: Filter, plugins: CreatorFieldSource[]): Promise<string[]> {
  const fields = ['_id', 'kind', 'sort_title', 'quantity', ...new Set(plugins.map(p => p.creatorField))];
  return duplicateIds(await db.items.find(filter, { fields }), plugins);
}
