import assert from 'node:assert/strict';
import test from 'node:test';
import { changedFields, eventFor } from '../core/itemEvents';
import { closeDatabase, openDatabase, RecordChange, Table } from '../core/db/sqlite/database';

test('the fields that changed, without the notes the app keeps nor the ids of list entries', () => {
  const before = { title: 'Blue', label: 'A', updated_at: new Date(1), sort_title: 'blue', tracklist: [{ _id: 'x', title: 'Carey' }], extra: { a: 1, b: 2 } };
  const after = { title: 'Blue', label: 'B', updated_at: new Date(2), sort_title: 'other', tracklist: [{ _id: 'y', title: 'Carey' }], extra: { a: 1, b: 3, c: 4 } };
  assert.deepEqual(changedFields(before, after), ['label', 'extra.b', 'extra.c']);
  assert.deepEqual(changedFields(before, { ...before, updated_at: new Date(3) }), []);
  assert.deepEqual(changedFields({ year: 1971 }, {}), ['year']);
});

test('a table reports what a transaction did once it landed, and nothing it took back', () => {
  openDatabase(':memory:');
  try {
    const table = new Table('things');
    const seen: RecordChange[][] = [];
    table.onCommit = changes => { seen.push(changes); };
    table.transaction(() => {
      table.insert({ _id: 'a', n: 1 });
      table.replace({ _id: 'a', n: 2 });
      table.insert({ _id: 'b', n: 1 });
      table.remove(['b']);
    });
    assert.deepEqual(seen.splice(0), [[{ id: 'a', before: null, after: { _id: 'a', n: 2 } }, { id: 'b', before: null, after: null }]]);
    assert.throws(() => table.transaction(() => { table.replace({ _id: 'a', n: 3 }); throw new Error('no'); }));
    assert.equal(seen.length, 0);
    assert.equal(table.remove(['a']), 1);
    assert.deepEqual(seen.splice(0), [[{ id: 'a', before: { _id: 'a', n: 2 }, after: null }]]);
    // A reporter that breaks does not undo the write it was told about.
    table.onCommit = () => { throw new Error('listener bug'); };
    table.transaction(() => table.insert({ _id: 'c', n: 1 }));
    assert.deepEqual(table.get('c'), { _id: 'c', n: 1 });
  } finally {
    closeDatabase();
  }
});

test('each listener is told what others did, with the latest item, whoever wrote last', () => {
  const v = (label: string, plays: number) => ({ _id: 'a', label, plays });
  // Someone edits, the counter writes, someone edits again.
  const steps = [
    { source: '', before: v('A', 0), after: v('B', 0) },
    { source: 'counter', before: v('B', 0), after: v('B', 1) },
    { source: '', before: v('B', 1), after: v('C', 1) }
  ];
  assert.deepEqual(eventFor('counter', steps), { created: false, changed: ['label'], previous: v('A', 0), item: v('C', 1), deleted: false });
  assert.deepEqual(eventFor('other', steps)!.changed, ['label', 'plays']);
  assert.deepEqual(eventFor('other', steps)!.item, v('C', 1));
  assert.equal(eventFor('counter', [steps[1]!]), null, 'its own write is not told back');
  // A creation the counter wrote on is still a creation.
  const born = [{ source: '', before: null, after: v('A', 0) }, steps[1]!];
  assert.equal(eventFor('counter', born)!.created, true);
  // Deleted by someone, then: told, unless it came and went in between.
  const gone = { source: '', before: v('B', 1), after: null };
  assert.equal(eventFor('counter', [steps[1]!, gone])!.deleted, true);
  assert.equal(eventFor('counter', [...born, gone]), null);
});
