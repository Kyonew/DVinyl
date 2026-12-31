import assert from 'node:assert/strict';
import test from 'node:test';
import { bulkRefreshSummary } from '../core/bulkRefresh';
import { legoPlugin } from '../plugins/lego';
import { REBRICKABLE_MIN_REQUEST_INTERVAL_MS, RequestPacer } from '../plugins/lego/rebrickable';

test('LEGO bulk refresh waits long enough between sets for Rebrickable', () => {
  assert.ok((legoPlugin.bulkRefreshDelayMs ?? 0) >= 2000, 'LEGO sets need a gap of at least two seconds');
  assert.ok(REBRICKABLE_MIN_REQUEST_INTERVAL_MS >= 1000, 'each Rebrickable request is spaced at least one second apart');
});

test('the Rebrickable request pacer spaces concurrent requests and keeps their order', async () => {
  let now = 0;
  const waits: number[] = [];
  const starts: number[] = [];
  const pacer = new RequestPacer(1100, () => now, async (ms) => {
    waits.push(ms);
    now += ms;
  });

  const results = await Promise.all([
    pacer.run(async () => {
      starts.push(now);
      now += 50;
      return 'first';
    }),
    pacer.run(async () => {
      starts.push(now);
      return 'second';
    })
  ]);

  assert.deepEqual(results, ['first', 'second']);
  assert.deepEqual(starts, [0, 1100]);
  assert.deepEqual(waits, [1050]);
});

test('a bulk refresh summary reports failed items apart from updated ones', () => {
  assert.deepEqual(bulkRefreshSummary(10, 3), { count: 10, updated: 7, failed: 3 });
  assert.deepEqual(bulkRefreshSummary(10, 0), { count: 10, updated: 10, failed: 0 });
  assert.deepEqual(bulkRefreshSummary(2, 5), { count: 2, updated: 0, failed: 2 });
});
