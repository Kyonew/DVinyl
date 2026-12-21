import { registry } from './registry';
import { PluginDefinition } from './types';
import { getExtraFields, toFieldDefinitions } from './pluginExtraFields';
import { withFieldDefaults } from './fieldDefaults';
import { CONDITION_FIELD, conditionPartsFor, conditionScale } from './copyCondition';

/**
 * Per-collection overrides for plugins (native and custom alike):
 *   - cosmetics, in settings.pluginCustomization:
 *       { [pluginId]: { icon: 'fa-xxx', formatColors: { [formatValue]: paletteColor } } }
 *   - user-defined fields, in settings.pluginExtraFields (see pluginExtraFields.ts)
 *
 * Plugin definitions are shared singletons, so they are never mutated. Instead,
 * each request gets decorated shallow clones through a registry facade placed on
 * res.locals.registry, plus a res.render wrapper for the routes that hand a
 * `plugin` object straight to their view. Business logic keeps importing the
 * real registry and never sees the overrides.
 */
export interface PluginCosmetics {
  icon?: string;
  formatColors?: Record<string, string>;
  // Fields shown under the cover on cards; overrides the plugin's defaultCardFields.
  // An empty array is a deliberate "title only", so presence is what matters here.
  cardFields?: string[];
  // Formats listed alphabetically rather than in the order the plugin declares them.
  // Off by default: a native plugin's order carries meaning that sorting would lose.
  sortFormats?: boolean;
  // The parts a copy's condition is told by, for this collection (core/copyCondition.ts).
  // Absent, the type's own; an empty list is a deliberate "no condition".
  conditionParts?: { id: string; label: string; kinds?: string[] }[];
  // Set once a collection unticks the condition among the card fields. Kept apart from
  // cardFields, which may have been saved before copies had a condition to show.
  hideConditionIcons?: boolean;
  // Field shown in a free corner of a cover. Empty by default: the corner stays clean
  // unless a collection asks for something there.
  cornerField?: string;
  // Which corner it sits in, among those the format badge does not occupy. See
  // CORNER_POSITIONS in core/cardFields.ts.
  cornerPosition?: string;
  // Filters switched on or off for this type on the collection page, by id. Only what
  // differs from the default is stored; see core/filterFields.ts.
  filters?: Record<string, boolean>;
  // Fields shown as columns in the table view. An empty array is a deliberate "title only".
  // Absent, the table follows the card fields; see core/cardFields.ts.
  tableColumns?: string[];
  // Where fields sit on the item page, for those moved from the type's default. See
  // core/detailPlacement.ts.
  detailFields?: Record<string, 'shown' | 'more' | 'hidden'>;
}

export type PluginCustomizationMap = Record<string, PluginCosmetics>;

export function decoratePlugin(
  plugin: PluginDefinition,
  map: PluginCustomizationMap,
  settings?: any,
  t?: (key: string, opts?: any) => string
): PluginDefinition {
  const cosmetics = map?.[plugin.id];
  const extraDefs = settings ? getExtraFields(settings, plugin.id) : [];
  const hasCosmetics = !!cosmetics && (!!cosmetics.icon || !!cosmetics.formatColors || !!cosmetics.cardFields || !!cosmetics.sortFormats || !!cosmetics.cornerField || !!cosmetics.tableColumns || !!cosmetics.detailFields);
  // By its type too: a plugin written by hand may have a field of its own by that name.
  const hasCondition = (plugin.formFields || []).some(f => f.name === CONDITION_FIELD && f.type === 'condition');
  if (!hasCosmetics && extraDefs.length === 0 && !hasCondition) return plugin;

  const clone: any = { ...plugin };
  if (hasCondition) {
    // The condition field carries the parts this collection rates its copies by, or goes
    // when it has none: a type nobody gave a part to shows no condition anywhere.
    const parts = conditionPartsFor(settings, plugin);
    clone.formFields = parts.length === 0
      ? (plugin.formFields || []).filter(f => f.name !== CONDITION_FIELD)
      : (plugin.formFields || []).map(f => (f.name === CONDITION_FIELD
        ? { ...f, conditionParts: parts, conditionScale: conditionScale(plugin), conditionKindField: plugin.conditionKindField }
        : f));
  }
  // Read straight off the decorated plugin by getCornerBadge(), the way cardFields is.
  if (cosmetics?.cornerField) {
    clone.cornerField = cosmetics.cornerField;
    clone.cornerPosition = cosmetics.cornerPosition;
  }
  if (cosmetics?.icon) {
    // PluginDefinition.icon is stored without the 'fa-' prefix (views prepend it)
    clone.icon = cosmetics.icon.replace(/^fa-/, '');
  }
  if (cosmetics?.formatColors) {
    // cardBadge implementations resolve colors through this.formats, so
    // recoloring the clone's formats also recolors the card badges.
    clone.formats = (plugin.formats || []).map(f =>
      cosmetics.formatColors![f.value]
        ? { ...f, color: `bg-${cosmetics.formatColors![f.value]}-600/90` }
        : f
    );
  }
  if (cosmetics?.cardFields) {
    clone.defaultCardFields = cosmetics.cardFields;
  }
  if (hasCondition) {
    // The condition's icons are on the cards of any type with parts to rate, unless the
    // collection took them off: only a rated copy shows any.
    const lines = (clone.defaultCardFields || [clone.creatorField]).filter((name: string) => name !== CONDITION_FIELD);
    const rated = clone.formFields.some((f: any) => f.name === CONDITION_FIELD);
    clone.defaultCardFields = rated && !cosmetics?.hideConditionIcons ? [...lines, CONDITION_FIELD] : lines;
  }
  if (cosmetics?.tableColumns) {
    clone.tableColumns = cosmetics.tableColumns;
  }
  if (cosmetics?.detailFields) {
    clone.detailPlacement = cosmetics.detailFields;
  }
  if (cosmetics?.sortFormats) {
    // Sorted on what the reader sees, not on the raw label: a native plugin's labels are
    // translation keys, so ordering those would follow the key rather than the language.
    const shown = (label: string) => (t ? t(label, { defaultValue: label }) : label);
    const byLabel = (a: any, b: any) => shown(a.label).localeCompare(shown(b.label));
    clone.formats = [...(clone.formats || [])].sort(byLabel);
    // The form's own format select, whose options were built from the same list. Its
    // leading blank entry stays put: it is not a format, it is the absence of one.
    clone.formFields = (clone.formFields || []).map((f: any) => {
      if (f.name !== 'format' || !Array.isArray(f.options)) return f;
      const blanks = f.options.filter((o: any) => o.value === '');
      const rest = f.options.filter((o: any) => o.value !== '').sort(byLabel);
      return { ...f, options: [...blanks, ...rest] };
    });
  }
  if (extraDefs.length > 0) {
    // Appended, so user-defined fields land at the end of their own group and the
    // plugin's own field order is untouched. Reads the clone, not the plugin, so it
    // keeps whatever the blocks above already rewrote.
    clone.formFields = [...(clone.formFields || []), ...toFieldDefinitions(extraDefs)];
  }
  return clone as PluginDefinition;
}

export function applyPluginCustomization(res: any): void {
  const settings = res.locals.settings;
  const map: PluginCustomizationMap = settings?.pluginCustomization || {};
  const t = res.locals.t;
  const decorate = (p: PluginDefinition | undefined) => (p ? decoratePlugin(p, map, settings, t) : p);

  res.locals.registry = {
    getAll: () => registry.getAll().map(p => decorate(p)),
    getEnabled: (settings: any) => registry.getEnabled(settings).map(p => decorate(p)),
    get: (id: string) => decorate(registry.get(id)),
    getByKind: (kind: string) => decorate(registry.getByKind(kind)),
    getApiKeyStatus: () => registry.getApiKeyStatus(),
    getPluginSetting: (settings: any, pluginId: string, key: string) => registry.getPluginSetting(settings, pluginId, key),
    getDefaultStatsWidgets: () => registry.getDefaultStatsWidgets()
  };

  const render = res.render.bind(res);
  res.render = function (view: string, locals?: any, cb?: any) {
    if (locals && typeof locals === 'object') {
      for (const key of ['plugin', 'selectedPlugin'] as const) {
        if (locals[key]) locals[key] = decorate(locals[key]);
      }
      // Both forms only ever add a new item: the fields added to the plugin start on their
      // default, read from the decorated plugin since that is where they are declared.
      if ((view === 'confirm' || view === 'manual-add') && locals.item && locals.plugin) {
        locals.item = withFieldDefaults(locals.plugin.formFields || [], locals.item);
      }
      if (Array.isArray(locals.enabledPlugins)) {
        locals.enabledPlugins = locals.enabledPlugins.map((p: PluginDefinition) => decorate(p));
      }
    }
    return render(view, locals, cb);
  };
}
