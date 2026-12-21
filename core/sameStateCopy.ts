import { PluginDefinition } from './types';
import { db } from './db';
import { ci, and, eq, idOf } from './db/query';
import { pluginKindFilter } from '../utils/visibilityHelper';
import { sameCondition } from './copyCondition';

const plain = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/**
 * The owned copy an add is one more of, given the duplicate its type found: that one when
 * it is in the same condition, else another copy of the very same thing that is. Null
 * when none is: two copies in different conditions are two entries on the shelf.
 *
 * A type's own lookup answers with a single item, which may be the rated copy when the
 * unrated one beside it is the match.
 */
export async function copyInSameState(plugin: PluginDefinition, duplicate: any, condition: unknown): Promise<any | null> {
  if (!duplicate || sameCondition(duplicate.condition, condition)) return duplicate || null;
  const alike = ['format', 'media_type', 'season', plugin.creatorField, plugin.externalIdField, ...(plugin.duplicateCheckFields || [])]
    .filter((field): field is string => !!field);
  const copies: any[] = await db.items.find(and(
    eq('collection', idOf(duplicate.collection)),
    eq('in_wishlist', false),
    pluginKindFilter(plugin),
    ci('title', String(duplicate.title || '').trim())
  ), { defaults: true });
  return copies.find(copy => alike.every(field => plain(copy[field]) === plain(duplicate[field]))
    // No barcode yet still matches, as in the types' own lookups.
    && (!plain(copy.barcode) || !plain(duplicate.barcode) || plain(copy.barcode) === plain(duplicate.barcode))
    && sameCondition(copy.condition, condition)) || null;
}
