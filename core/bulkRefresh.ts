/**
 * What a bulk metadata refresh reports back to the admin page.
 *
 * `count` stays the number of items visited, as it always was. `updated` and `failed`
 * split that count so a run that skipped some items can say so instead of looking
 * completely successful.
 */
export interface BulkRefreshSummary {
  count: number;
  updated: number;
  failed: number;
}

export function bulkRefreshSummary(total: number, failed: number): BulkRefreshSummary {
  const safeTotal = Math.max(0, total);
  const safeFailed = Math.max(0, Math.min(safeTotal, failed));
  return { count: safeTotal, updated: safeTotal - safeFailed, failed: safeFailed };
}
