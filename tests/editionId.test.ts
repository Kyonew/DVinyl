import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areOtherEditions, editionIdOf } from '../core/editionId';
import { musicPlugin } from '../plugins/music';
import { legoPlugin } from '../plugins/lego';
import { gamesPlugin } from '../plugins/games';

test('two different ids are two editions, whether read from a form or from the database', () => {
  assert.equal(editionIdOf(musicPlugin, { discogs_id: '87173' }), 87173);
  assert.equal(areOtherEditions(musicPlugin, { discogs_id: 2429808 }, { discogs_id: '87173' }), true);
  assert.equal(areOtherEditions(musicPlugin, { discogs_id: 87173 }, { discogs_id: '87173' }), false);
  assert.equal(areOtherEditions(legoPlugin, { set_num: '60004-1' }, { set_num: '60110-1' }), true);
  assert.equal(areOtherEditions(legoPlugin, { set_num: '60004-1' }, { set_num: '60004' }), false, 'the number on the box is the first version');
  assert.equal(areOtherEditions(legoPlugin, { set_num: '60004-2' }, { set_num: '60004' }), true);
});

test('an item without an id may still be either edition', () => {
  for (const discogs_id of [undefined, null, '']) {
    assert.equal(areOtherEditions(musicPlugin, { discogs_id }, { discogs_id: 87173 }), false);
  }
});

test('an id naming the work says nothing of the edition', () => {
  assert.equal(editionIdOf(gamesPlugin, { igdb_id: 1 }), null);
  assert.equal(areOtherEditions(gamesPlugin, { igdb_id: 1 }, { igdb_id: 2 }), false);
});
