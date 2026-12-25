import { db } from './db';
import { and, idOf, isIn } from './db/query';
import { buildSortTitle } from './helpers';
import { legacySource, legacyIdFieldFor } from './sources';
import { PluginDefinition } from './types';
import { pluginKindFilter, shelfFilter } from '../utils/visibilityHelper';

/** One copy on the shelf that a search result stands for. */
export interface OwnedCopy {
  /**
   * What tells this copy apart: what its card badge says (a game's platform, a record's
   * format) and its region. Catalogue keys or plain words, for the page to translate.
   */
  labels: string[];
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

// The badge its card wears, read like views/partials/cover-badge.ejs does: the plugin's own
// wording, or the item's format as the plugin names it.
function badgeLabel(plugin: PluginDefinition, item: any, settings: any): string {
  if (plugin.cardBadge) return plugin.cardBadge(item, settings)?.label || '';
  const format = String(item.format || item.media_type || '').toLowerCase();
  return (plugin.formats || []).find((f: any) => f.value === format)?.label || format;
}

/**
 * For each candidate (a search result), the copies of it the active collection already
 * holds: its owned shelf only, as this reader sees it, items kept in a box included.
 *
 * The same matching as the wishes found in a search (core/memberWishes.ts): an item that
 * came from a source matches that release only, through the source pair or the plugin's
 * older id; an item entered by hand, naming no release, matches the same title by the
 * same creator, flagged as a near match.
 *
 * The shelf is read once for the whole page of results, and only for what the matching
 * needs; the few copies found are then read whole, a plugin's badge may look at any field.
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
  ), { fields: ['title', plugin.creatorField, 'source', 'source_id', ...(legacyField ? [legacyField] : [])] });
  if (items.length === 0) return empty;

  const keyed = items.map((item: any) => ({
    id: String(item._id),
    exact: new Set([
      sourceKey(item.source, item.source_id),
      legacyField && fallback ? sourceKey(fallback.id, item[legacyField]) : ''
    ].filter(Boolean)),
    // Not the stored sort_title: it drops the articles its collection chose, while the
    // candidate's title drops the default ones.
    near: `${buildSortTitle(item.title)}\u0000${foldCreator(item[plugin.creatorField])}`
  }));

  const matches = candidates.map(candidate => {
    const exactKey = sourceKey(candidate.source, candidate.source_id ?? candidate.id);
    const creator = foldCreator(candidate[plugin.creatorField] ?? candidate.creator);
    const nearKey = creator ? `${buildSortTitle(candidate.title)}\u0000${creator}` : '';
    return keyed.flatMap(({ id, exact, near }) => {
      const isExact = !!exactKey && exact.has(exactKey);
      if (!isExact && (exact.size > 0 || !nearKey || near !== nearKey)) return [];
      return [{ id, exact: isExact }];
    });
  });

  const ids = [...new Set(matches.flat().map(m => m.id))];
  if (ids.length === 0) return empty;
  const owned = new Map((await db.items.find(isIn('_id', ids.map(idOf)))).map((item: any) => [String(item._id), item]));

  return matches.map(found => {
    const copies: OwnedCopy[] = [];
    for (const { id, exact } of found) {
      const item = owned.get(id);
      if (!item) continue;
      const labels = [badgeLabel(plugin, item, collection.settings), item.region]
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean);
      const quantity = quantityOf(item.quantity);
      // Two entries nothing tells apart are one line with their copies added up.
      const same = copies.find(c => c.exact === exact && c.labels.join('\u0000') === labels.join('\u0000'));
      if (same) same.quantity += quantity;
      else copies.push({ labels, quantity, exact });
    }
    if (copies.length === 0) return null;
    return {
      total: copies.reduce((sum, c) => sum + c.quantity, 0),
      exact: copies.some(c => c.exact),
      copies
    };
  });
}
