import { db } from './db';
import { and } from './db/query';
import { buildSortTitle } from './helpers';
import { legacySource, legacyIdFieldFor } from './sources';
import { PluginDefinition } from './types';
import { pluginKindFilter, shelfFilter } from '../utils/visibilityHelper';

/** One copy on the shelf that a search result stands for. */
export interface OwnedCopy {
  /** What tells this copy apart, as its card badge says it (a game's platform), and its region. */
  label: string;
  quantity: number;
  /** True for the very release; false for the same title by the same creator. */
  exact: boolean;
}

/** What the collection already holds of a search result. */
export interface OwnedSummary {
  /** Copies held, not entries: an item owned twice counts twice. */
  total: number;
  /** True when at least one copy is the very release. */
  exact: boolean;
  copies: OwnedCopy[];
}

const foldCreator = (value: unknown): string => buildSortTitle(Array.isArray(value) ? value.join(', ') : String(value ?? ''));
const sourceKey = (source: unknown, id: unknown) => (source && id !== undefined && id !== null && id !== '' ? `${source}\u0000${id}` : '');
const quantityOf = (value: unknown): number => {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

/**
 * For each candidate (a search result), the copies of it the active collection already
 * holds: its owned shelf only, as this reader sees it, items kept in a box included.
 *
 * The same matching as the wishes found in a search (core/memberWishes.ts): an item that
 * came from a source matches that release only, through the source pair or the plugin's
 * older id; an item entered by hand, naming no release, matches the same title by the
 * same creator, flagged as a near match. One read for the whole page of results.
 */
export async function ownedCopiesFor(
  plugin: PluginDefinition,
  collection: { id: any; isAdmin: boolean; settings: any },
  candidates: Record<string, any>[]
): Promise<(OwnedSummary | null)[]> {
  const empty = candidates.map(() => null);
  if (!collection.id || candidates.length === 0) return empty;

  const fallback = legacySource(plugin);
  const legacyField = legacyIdFieldFor(plugin, fallback);
  const items = await db.items.find(and(
    shelfFilter({
      collectionId: collection.id,
      inWishlist: false,
      isAdmin: collection.isAdmin,
      settings: collection.settings,
      keepInside: true
    }),
    pluginKindFilter(plugin)
  ));
  if (items.length === 0) return empty;

  const keyed = items.map((item: any) => ({
    item,
    exact: new Set([
      sourceKey(item.source, item.source_id),
      legacyField && fallback ? sourceKey(fallback.id, item[legacyField]) : ''
    ].filter(Boolean)),
    near: `${item.sort_title || buildSortTitle(item.title)}\u0000${foldCreator(item[plugin.creatorField])}`
  }));

  return candidates.map(candidate => {
    const exactKey = sourceKey(candidate.source, candidate.source_id ?? candidate.id);
    const creator = foldCreator(candidate[plugin.creatorField] ?? candidate.creator);
    const nearKey = creator ? `${buildSortTitle(candidate.title)}\u0000${creator}` : '';

    const copies: OwnedCopy[] = [];
    for (const { item, exact, near } of keyed) {
      const isExact = !!exactKey && exact.has(exactKey);
      if (!isExact && (exact.size > 0 || !nearKey || near !== nearKey)) continue;
      const label = [plugin.cardBadge?.(item, collection.settings)?.label, item.region]
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean)
        .join(' · ');
      copies.push({ label, quantity: quantityOf(item.quantity), exact: isExact });
    }
    if (copies.length === 0) return null;
    return {
      total: copies.reduce((sum, c) => sum + c.quantity, 0),
      exact: copies.some(c => c.exact),
      copies
    };
  });
}
