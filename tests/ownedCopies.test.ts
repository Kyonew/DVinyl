import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { db } from '../core/db';
import { ownedCopiesFor } from '../core/ownedCopies';

const original = { items: db.items.find };
afterEach(() => { (db.items as any).find = original.items; });

const plugin: any = {
  id: 'games', kind: 'Game', creatorField: 'publisher', externalIdField: 'igdb_id',
  sources: [{ id: 'igdb', name: 'IGDB', search: async () => [], getDetails: async () => ({}) }],
  cardBadge: (item: any) => ({ label: item.platform || 'Game', colorClass: '' })
};
const SHELF = 'c'.repeat(24);
const collection = { id: SHELF, isAdmin: true, settings: { modules: { games: true } } };

function stub(items: any[]) {
  const asked: any[] = [];
  (db.items as any).find = async (filter: any) => { asked.push(filter); return items; };
  return asked;
}

test('copies of the very release are counted, with what each one is', async () => {
  stub([
    { title: 'Final Fantasy X', publisher: 'Square', source: 'igdb', source_id: '1234', platform: 'PlayStation 2', region: 'PAL', quantity: 2 },
    // Older than the source pair: only the plugin's own id says which game it is.
    { title: 'Final Fantasy X', publisher: 'Square', igdb_id: 1234, platform: 'PS3', region: 'PAL' },
    // Another game of the same name names its own release: not this one.
    { title: 'Final Fantasy X', publisher: 'Square', source: 'igdb', source_id: '999', platform: 'PS4' }
  ]);
  const [ffx, none] = await ownedCopiesFor(plugin, collection, [
    { id: 1234, source: 'igdb', title: 'Final Fantasy X', publisher: 'Square' },
    { id: 5, source: 'igdb', title: 'Kingdom Hearts', publisher: 'Square' }
  ]);
  assert.deepEqual(ffx, {
    total: 3,
    exact: true,
    copies: [
      { label: 'PlayStation 2 · PAL', quantity: 2, exact: true },
      { label: 'PS3 · PAL', quantity: 1, exact: true }
    ]
  });
  assert.equal(none, null);
});

test('a copy entered by hand matches the same title by the same creator, as a near match', async () => {
  stub([
    { title: 'Shadow of the Colossus', publisher: 'Sony', platform: 'PlayStation 2', quantity: '0' },
    // No creator on the result: a title alone is too loose to claim.
    { title: 'Ico', publisher: 'Sony', platform: 'PlayStation 2' }
  ]);
  const [sotc, ico] = await ownedCopiesFor(plugin, collection, [
    { id: 7, source: 'igdb', title: 'shadow of the colossus', creator: 'sony' },
    { id: 8, source: 'igdb', title: 'Ico' }
  ]);
  assert.deepEqual(sotc, { total: 1, exact: false, copies: [{ label: 'PlayStation 2', quantity: 1, exact: false }] });
  assert.equal(ico, null);
});

test('nothing is read without a collection or without results', async () => {
  const asked = stub([{ title: 'X' }]);
  assert.deepEqual(await ownedCopiesFor(plugin, { ...collection, id: null }, [{ id: 1, title: 'X' }]), [null]);
  assert.deepEqual(await ownedCopiesFor(plugin, collection, []), []);
  assert.equal(asked.length, 0);
});

test('only the owned shelf of the active collection is read, as this reader sees it', async () => {
  const HIDDEN = 'e'.repeat(24);
  const settings = { modules: { games: true }, visibility: { applyToAdmin: false, hiddenItems: [HIDDEN], hiddenGenres: [], hiddenTypes: [] } };
  const asked = stub([]);
  await ownedCopiesFor(plugin, { id: SHELF, isAdmin: false, settings }, [{ id: 1, source: 'igdb', title: 'X', publisher: 'Y' }]);
  const query = JSON.stringify(asked[0]);
  assert.match(query, new RegExp(SHELF));
  assert.match(query, new RegExp(HIDDEN), 'what the rules hide from this reader stays out');
  assert.match(query, /"in_wishlist"[^}]*false/, 'a wish is not a copy owned');
});
