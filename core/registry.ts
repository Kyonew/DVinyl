import { db } from './db';
import { PluginDefinition } from './types';
import { DEFAULT_PLACEHOLDER_IMAGE } from './placeholderImage';
import { imagesForItem } from './itemImages';
import { pluginSources, isSourceConfigured, isSearchable, requiredEnvKeysFor } from './sources';
import { INHERIT_PRESET } from './theme';
import { addExtraFormatsField } from './extraFormats';
import { addConditionField } from './copyCondition';
import { rememberCreatorField, forgetCreatorField } from './sortCreators';
import { rememberImageFields, forgetImageFields } from './itemImageStorage';

const FLATTENS_EXTRA = Symbol('flattensExtra');
const RESOLVES_PLACEHOLDER = Symbol('resolvesPlaceholder');

/**
 * Wraps formatForView so the user-defined values stored in item.extra are also
 * readable at the top level of the view model. Views index fields as
 * `item[field.name]`, and the extra fields are declared with a plain name, so
 * without this every one of them would render empty.
 *
 * Done once at registration rather than in each of the plugins' formatForView.
 * An extra value whose key is a native field name is never lifted, not even when the
 * native value is empty: such a key is a leftover from before a plugin declared that
 * field, and lifting it would show it, prefill the edit form with it, and write it
 * into the native path on the next save.
 */
function flattenExtraValues(plugin: PluginDefinition): void {
  if ((plugin as any)[FLATTENS_EXTRA]) return;
  const original = plugin.formatForView.bind(plugin);
  const nativeNames = new Set<string>([
    ...db.items.baseFieldNames(),
    ...Object.keys(plugin.storedFields || {}),
    ...(plugin.formFields || []).map(f => f.name)
  ]);
  if (plugin.creatorField) nativeNames.add(plugin.creatorField);
  if (plugin.externalIdField) nativeNames.add(plugin.externalIdField);
  plugin.formatForView = function (item: any): any {
    const view = original(item);
    if (!view || typeof view !== 'object') return view;
    const extra = view.extra;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return view;
    const lifted: Record<string, any> = {};
    for (const [key, value] of Object.entries(extra)) {
      if (!nativeNames.has(key)) lifted[key] = value;
    }
    return { ...lifted, ...view };
  };
  (plugin as any)[FLATTENS_EXTRA] = true;
}

/**
 * Wraps formatForView so items with no cover of their own render the plugin's default
 * image. Resolved here rather than stored on the item, so changing a plugin's default
 * cover applies to everything already saved instead of only to the next additions.
 *
 * Items added before this existed hold the generic logo path verbatim in cover_image
 * (it used to be a manual-add default), so that value counts as "no cover" too.
 */
function resolvePlaceholderCover(plugin: PluginDefinition): void {
  if ((plugin as any)[RESOLVES_PLACEHOLDER]) return;
  const original = plugin.formatForView.bind(plugin);
  plugin.formatForView = function (item: any): any {
    const view = original(item);
    if (!view || typeof view !== 'object') return view;
    const placeholder = plugin.placeholderImage || DEFAULT_PLACEHOLDER_IMAGE;
    const images = imagesForItem(view).filter(image =>
      image !== DEFAULT_PLACEHOLDER_IMAGE && image !== placeholder
    );
    view.cover_image = images[0] || placeholder;
    view.user_image = images[1] || '';
    view.images = images.length > 0 ? images : [placeholder];
    return view;
  };
  (plugin as any)[RESOLVES_PLACEHOLDER] = true;
}

/**
 * Gives every item type the fields the core keeps for any copy of anything, whatever its
 * plugin declares: what the owner paid for it, today. Placed after the location when the
 * plugin has one, so the facts about the copy stay together; a plugin declaring the
 * field itself keeps its own definition.
 */
function addCoreCopyFields(plugin: PluginDefinition): void {
  const fields = plugin.formFields || (plugin.formFields = []);
  if (fields.some(f => f.name === 'purchase_price')) return;
  const field = {
    name: 'purchase_price',
    label: 'common.purchase_price',
    type: 'number' as const,
    showIn: ['edit', 'confirm', 'manual', 'detail'] as ('edit' | 'confirm' | 'manual' | 'detail')[],
    group: 'metadata' as const
  };
  const after = fields.findIndex(f => f.name === 'location');
  if (after >= 0) fields.splice(after + 1, 0, field);
  else fields.push(field);
}

class PluginRegistry {
  private plugins: Map<string, PluginDefinition> = new Map();

  register(plugin: PluginDefinition): void {
    addCoreCopyFields(plugin);
    addExtraFormatsField(plugin);
    addConditionField(plugin);
    flattenExtraValues(plugin);
    resolvePlaceholderCover(plugin);
    this.plugins.set(plugin.id, plugin);

    try {
      db.items.registerType(plugin.kind, plugin.storedFields || {});
      rememberCreatorField(plugin.kind, plugin.creatorField, plugin.matchesLegacyItems);
      rememberImageFields(plugin.kind, Object.entries(plugin.storedFields || {}).filter(([, field]) => field.image).map(([name]) => name));
      console.log(`[PluginRegistry] Registered item type ${plugin.kind}`);
    } catch (err: any) {
      console.warn(`[PluginRegistry] Item type ${plugin.kind} registry warning: ${err.message}`);
    }
  }

  /**
   * Removes a plugin (custom-plugin edit/delete at runtime). Also drops its item type,
   * so re-registering with updated fields works without restart.
   */
  unregister(id: string): void {
    const plugin = this.plugins.get(id);
    if (!plugin) return;
    this.plugins.delete(id);
    try {
      db.items.unregisterType(plugin.kind);
      forgetCreatorField(plugin.kind);
      forgetImageFields(plugin.kind);
      console.log(`[PluginRegistry] Unregistered plugin ${id} (${plugin.kind})`);
    } catch (err: any) {
      console.warn(`[PluginRegistry] Unregister ${id} warning: ${err.message}`);
    }
  }

  get(id: string): PluginDefinition | undefined {
    return this.plugins.get(id);
  }

  getByKind(kind: string): PluginDefinition | undefined {
    return Array.from(this.plugins.values()).find(p => p.kind === kind);
  }

  getAll(): PluginDefinition[] {
    return Array.from(this.plugins.values());
  }

  getEnabled(settings: any): PluginDefinition[] {
    return this.getAll().filter(p => settings?.modules?.[p.collectionType] === true);
  }

  /**
   * Map collectionType -> whether the plugin can be enabled as things stand.
   *
   * One working source is enough. A plugin with several of them is usable as soon as
   * any one answers, and keeping the old "every declared key must be set" rule would
   * hold a plugin shut over credentials for a database its owner never intends to use.
   * The plugin's own requiredEnvKeys, which are about the plugin rather than about
   * where it searches, are still all required.
   */
  getApiKeyStatus(): Record<string, boolean> {
    const status: Record<string, boolean> = {};
    for (const p of this.getAll()) {
      const ownKeys = (p.requiredEnvKeys || []).every(k => !!process.env[k]);
      // Only the sources that can be searched decide. An image source is not what makes
      // a module usable, and counting it would report a plugin ready because the service
      // it fetches cover art from is configured while the one it looks items up in is not.
      const searchable = pluginSources(p).filter(isSearchable);
      status[p.collectionType] = ownKeys && (searchable.length === 0 || searchable.some(isSourceConfigured));
    }
    return status;
  }

  /** Every environment variable a plugin needs to be fully usable, its sources' included. */
  getRequiredEnvKeys(plugin: PluginDefinition): string[] {
    return requiredEnvKeysFor(plugin);
  }

  /** Reads a plugin-scoped setting value, falling back to the plugin's declared default. */
  getPluginSetting(settings: any, pluginId: string, key: string): any {
    const stored = settings?.pluginSettings?.[pluginId]?.[key];
    if (stored !== undefined) return stored;
    const def = this.get(pluginId)?.settings?.find(s => s.key === key);
    return def ? def.default : undefined;
  }

  // Fresh-install defaults, all derived from the registered plugins

  /** modules map for a brand-new install: each plugin on/off per `enabledByDefault` */
  getDefaultModules(): Record<string, boolean> {
    const modules: Record<string, boolean> = {};
    for (const p of this.getAll()) {
      modules[p.collectionType] = p.enabledByDefault === true;
    }
    return modules;
  }

  /** plugin-scoped settings map seeded from each plugin's declared setting defaults */
  getDefaultPluginSettings(): Record<string, Record<string, any>> {
    const out: Record<string, Record<string, any>> = {};
    for (const p of this.getAll()) {
      if (p.settings && p.settings.length > 0) {
        const bucket: Record<string, any> = {};
        for (const s of p.settings) bucket[s.key] = s.default;
        out[p.id] = bucket;
      }
    }
    return out;
  }

  /** theme presets map: 'home' + one entry per plugin, which wears the home page's */
  getDefaultThemes(): Record<string, { preset: string }> {
    const theme: Record<string, { preset: string }> = { home: { preset: 'default' } };
    for (const p of this.getAll()) {
      theme[p.collectionType] = { preset: INHERIT_PRESET };
    }
    return theme;
  }

  /** navbar shortcuts pre-selected on a fresh install: home + enabled-by-default plugins' shortcuts + wishlist */
  getDefaultNavbarShortcuts(): string[] {
    const enabledByDefault = this.getAll().filter(p => p.enabledByDefault);
    const pluginShortcuts = enabledByDefault.flatMap(p => (p.navbarShortcuts || []).map(s => s.id));
    return ['global_home', ...pluginShortcuts, 'global_wishlist'];
  }

  /** stats widgets pre-selected on a fresh install: total + enabled-by-default plugins' widgets */
  getDefaultStatsWidgets(): string[] {
    const enabledByDefault = this.getAll().filter(p => p.enabledByDefault);
    const pluginWidgets = enabledByDefault.flatMap(p => (p.statsWidgets || []).map(w => w.id));
    return ['total', ...pluginWidgets];
  }
}

export const registry = new PluginRegistry();

