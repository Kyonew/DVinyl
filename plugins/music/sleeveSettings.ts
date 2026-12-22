import { db } from '../../core/db';
import { all, eq, idOf } from '../../core/db/query';
import { CONDITION_FIELD, conditionPartField } from '../../core/copyCondition';
import { canonicalQuery } from '../../core/savedFilters';

const OLD = 'sleeve_condition';
const SLEEVE = conditionPartField('sleeve');

/**
 * A saved view's query asking for the sleeve by the condition's sleeve part. A view of
 * another type is left alone: a no-code plugin may have a field of that very name.
 */
function movedQuery(query: string): string {
  const params = new URLSearchParams(query);
  const wanted = params.get(`nf_${OLD}`);
  if (wanted === null || params.get('type') !== 'music') return query;
  params.delete(`nf_${OLD}`);
  params.set(`nf_${SLEEVE}`, wanted);
  return canonicalQuery(params.toString());
}

/**
 * What a collection's settings say of the sleeve condition of before, said of the condition
 * of the copy: the corner of the covers, the table's columns, the filter and the saved
 * views. Null when nothing names it.
 */
export function sleeveSettingsPatch(settings: any): Record<string, any> | null {
  const set: Record<string, any> = {};
  const music = settings?.pluginCustomization?.music;
  if (music && typeof music === 'object') {
    const next = { ...music };
    if (next.cornerField === OLD) next.cornerField = CONDITION_FIELD;
    // The cards show the condition's icons by themselves, below their lines of text.
    if (Array.isArray(next.cardFields)) next.cardFields = next.cardFields.filter((name: any) => name !== OLD);
    if (Array.isArray(next.tableColumns)) {
      next.tableColumns = [...new Set(next.tableColumns.map((name: any) => (name === OLD ? CONDITION_FIELD : name)))];
    }
    if (next.filters && typeof next.filters === 'object' && OLD in next.filters) {
      const { [OLD]: shown, ...filters } = next.filters;
      next.filters = { ...filters, [SLEEVE]: shown };
    }
    if (JSON.stringify(next) !== JSON.stringify(music)) set.pluginCustomization = { ...settings.pluginCustomization, music: next };
  }
  if (Array.isArray(settings?.savedFilters)) {
    const views = settings.savedFilters.map((view: any) =>
      (typeof view?.query === 'string' ? { ...view, query: movedQuery(view.query) } : view));
    if (JSON.stringify(views) !== JSON.stringify(settings.savedFilters)) set.savedFilters = views;
  }
  return Object.keys(set).length > 0 ? set : null;
}

/** Runs with the items' own move (migrateItems): at boot and after a restore. Idempotent. */
export async function migrateSleeveSettings(): Promise<void> {
  for (const settings of await db.settings.find(all())) {
    const set = sleeveSettingsPatch(settings);
    if (set) await db.settings.updateOne(eq('_id', idOf(settings._id)), { set }, { asStored: true });
  }
}
