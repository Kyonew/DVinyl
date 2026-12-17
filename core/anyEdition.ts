import { PluginDefinition } from './types';
import { pluginSources } from './sources';

/**
 * Turning an item into "any edition" of its work: it stops naming one release (one
 * pressing, one printing, one card of one set) and keeps everything else.
 *
 * What names a release is what a source handed out for it: the source and its id, the
 * plugin's own id field, the ids older items carry from before sources, and the barcode
 * printed on that edition. A plugin adds what else a copy of an item should not carry
 * over (copyDropFields, an ISBN for one). With none of them, a wish matches the same
 * title by the same creator in every search (core/memberWishes.ts), and the item no
 * longer refreshes from a source, as there is no record left to read.
 */

/** The paths that name one release on an item of this plugin. */
export function editionFields(plugin: PluginDefinition): string[] {
  const fields = new Set<string>(['source', 'source_id', 'barcode']);
  if (plugin.externalIdField) fields.add(plugin.externalIdField);
  for (const source of pluginSources(plugin)) {
    if (source.legacyIdField) fields.add(source.legacyIdField);
  }
  for (const field of plugin.copyDropFields || []) fields.add(field);
  return [...fields];
}

function filled(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

/** Whether the item still names a release, so the action has something to do. */
export function namesEdition(plugin: PluginDefinition, item: any): boolean {
  return editionFields(plugin).some(field => filled(item?.[field]));
}

/**
 * The write that makes the item any edition, or null when it already is. The source
 * pair and the barcode go back to their empty defaults; the other ids are removed. What
 * the source last said (source_values) goes too, as nothing is compared to it any more.
 */
export function anyEditionPatch(plugin: PluginDefinition, item: any): { set: Record<string, any>; unset: string[] } | null {
  if (!namesEdition(plugin, item)) return null;
  const set: Record<string, any> = { source: '', source_id: '', barcode: '', barcode_locked: false };
  const unset = editionFields(plugin).filter(field => !(field in set) && item?.[field] !== undefined);
  if (item?.source_values !== undefined) unset.push('source_values');
  return { set, unset };
}
