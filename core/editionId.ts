import { PluginDefinition } from './types';

/**
 * The id naming the exact edition `data` is, in the form two of them compare in. Null when
 * it has none, or when the type's id names the work rather than an edition.
 */
export function editionIdOf(plugin: PluginDefinition, data: Record<string, any>): string | number | null {
  const field = plugin.externalIdField;
  if (!field || !plugin.externalIdIsEdition) return null;
  const raw = String(data[field] ?? '').trim();
  if (!raw) return null;
  const id = plugin.normalizeEditionId?.(raw) ?? raw;
  if (plugin.storedFields?.[field]?.type !== 'number') return id;
  const number = parseInt(id, 10);
  return Number.isNaN(number) ? null : number;
}

/** Two editions known to differ. An item with no id yet may still be either one. */
export function areOtherEditions(plugin: PluginDefinition, a: Record<string, any>, b: Record<string, any>): boolean {
  const [first, second] = [editionIdOf(plugin, a), editionIdOf(plugin, b)];
  return first !== null && second !== null && first !== second;
}
