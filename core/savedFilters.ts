import { randomBytes } from 'crypto';
import type { PluginDefinition } from './types';

/**
 * Named views of the collection page ("7\" singles", "45 RPM"), kept per collection and
 * shared by its members. A saved filter is nothing but the page's own query string, so
 * whatever the page can filter, sort or show can be saved, now and as it grows, and
 * opening one is following a link.
 */

export interface SavedFilter {
  id: string;
  name: string;
  query: string;
}

export const MAX_SAVED_FILTERS = 30;
const MAX_NAME = 60;
const MAX_QUERY = 2000;
// Where the reader is on the page, not what they are looking at.
const NOT_PART_OF_A_VIEW = new Set(['page', 'furniture']);

/**
 * A query in one canonical spelling: parameters sorted, empty ones and paging dropped.
 * Two links that show the same thing then compare equal, which is how the page tells
 * which saved filter is the one being looked at.
 */
export function canonicalQuery(input: unknown): string {
  const params = new URLSearchParams();
  const source = typeof input === 'string'
    ? new URLSearchParams(input.replace(/^\?/, ''))
    : new URLSearchParams(Object.entries((input as Record<string, any>) || {}).flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value]).filter(v => typeof v === 'string').map(v => [key, v] as [string, string])));
  const pairs = [...source.entries()]
    .filter(([key, value]) => key && value.trim() !== '' && !NOT_PART_OF_A_VIEW.has(key))
    .sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
  for (const [key, value] of pairs) params.append(key, value);
  return params.toString();
}

/** The stored list, read defensively: whatever is not a well-formed entry is skipped. */
export function savedFiltersOf(settings: any): SavedFilter[] {
  const list = Array.isArray(settings?.savedFilters) ? settings.savedFilters : [];
  return list
    .filter((f: any) => f && typeof f.id === 'string' && typeof f.name === 'string' && typeof f.query === 'string')
    .map((f: any) => ({ id: f.id, name: f.name, query: f.query }));
}

/** A new entry from what a form posted, or the reason it is refused. */
export function newSavedFilter(name: unknown, query: unknown): SavedFilter | { error: string } {
  const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!cleanName) return { error: 'name_required' };
  const cleanQuery = canonicalQuery(String(query ?? '').slice(0, MAX_QUERY));
  if (!cleanQuery) return { error: 'nothing_to_save' };
  return { id: randomBytes(6).toString('hex'), name: cleanName, query: cleanQuery };
}

/**
 * Saved views offered as navbar shortcuts, beside the ones the core and the plugins
 * declare. A shortcut is stored by id in settings.navbarShortcuts, so a view's stays
 * `view_<its id>`: renaming the view renames the shortcut, and deleting it leaves an id
 * nothing resolves, which the navbar skips like any other unknown id.
 */
export const VIEW_SHORTCUT_PREFIX = 'view_';

export interface ViewShortcut {
  id: string;
  label: string;
  url: string;
  // The view's canonical query, which is how the navbar tells it is the page being shown.
  query: string;
  icon: string;
  // The type the view opens, when it names one the instance has: the navbar then hides
  // the shortcut while that type is switched off, as it does the type's own shortcuts.
  pluginId?: string;
  module?: string;
}

type ShortcutPlugin = Pick<PluginDefinition, 'id' | 'icon' | 'collectionType' | 'fastAddOptions'>;

/**
 * One shortcut per saved view, in the order the views were saved. The icon says what the
 * view shows: the format it filters on, else its type, else a bookmark for a view that
 * spans every type.
 */
export function viewShortcuts(settings: any, plugins: ShortcutPlugin[]): ViewShortcut[] {
  return savedFiltersOf(settings).map(view => {
    const params = new URLSearchParams(view.query);
    const plugin = plugins.find(p => p.id === params.get('type'));
    const format = params.get('format');
    const formatIcon = plugin && format
      ? (plugin.fastAddOptions || []).find(o => String(o.value) === format && o.icon)?.icon
      : undefined;
    const icon = formatIcon || (plugin ? 'fa-' + String(plugin.icon || 'box').replace(/^fa-/, '') : 'fa-bookmark');
    return {
      id: VIEW_SHORTCUT_PREFIX + view.id,
      label: view.name,
      url: '/collection?' + view.query,
      query: view.query,
      icon,
      ...(plugin ? { pluginId: plugin.id, module: plugin.collectionType } : {})
    };
  });
}
