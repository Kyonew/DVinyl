import { PluginDefinition } from './types';
import { extraSearchConditions } from './pluginExtraFields';
import { contains, eq, Filter, isId, or } from './db/query';

/**
 * What typing `text` in a search box looks for in the items of one collection. The
 * collection page and the search across collections both ask here, so an item found by
 * one is found by the other.
 *
 * `plugins` are the types the reader can see there: only their fields are looked into.
 * `withoutNotes` leaves the notes out, for a reader they are kept from: a search that
 * matched them would tell what they say one guess at a time.
 */
export function itemSearchFilter(settings: any, plugins: PluginDefinition[], text: string, options: { withoutNotes?: boolean } = {}): Filter {
  const paths = new Set(['title', 'barcode']);
  // Personal notes carry what has no field of its own: the films inside a box set, the
  // disc a bonus lives on. A search that skipped them could not find the box by any of
  // its contents.
  if (!options.withoutNotes) paths.add('comments');
  for (const plugin of plugins) {
    if (plugin.creatorField) paths.add(plugin.creatorField);
    for (const path of plugin.extraSearchFields || []) paths.add(path);
  }

  return or(
    ...[...paths].map(path => contains(path, text)),
    // The collection's own fields too (audio tracks, age rating...), so a value
    // typed into one can be found without opening its filter.
    ...extraSearchConditions(settings, plugins, text),
    ...(isId(text) ? [eq('_id', text)] : [])
  );
}
