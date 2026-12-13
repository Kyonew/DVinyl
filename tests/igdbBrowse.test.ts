import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrowseQuery, buildGamesQuery, buildGamesWhere, releasedIn, onPlatform } from '../plugins/games/igdbBrowse';

test('the address is read into a browse, anything odd falling back to the defaults', () => {
  assert.deepEqual(parseBrowseQuery({}), { platform: null, region: 'eu', sort: 'popular', q: '', hideOwned: false, page: 1 });
  assert.deepEqual(
    parseBrowseQuery({ platform: '8', region: 'jp', sort: 'az', q: '  Ico ', hide_owned: '1', page: '3' }),
    { platform: 8, region: 'jp', sort: 'az', q: 'Ico', hideOwned: true, page: 3 }
  );
  const odd = parseBrowseQuery({ platform: '8; fields *', region: 'mars', sort: 'drop', page: '-2', q: ['a', 'b'] });
  assert.equal(odd.platform, null, 'a platform that is not a plain number asks for nothing');
  assert.equal(odd.region, 'eu');
  assert.equal(odd.sort, 'popular');
  assert.equal(odd.page, 1);
  assert.equal(odd.q, '');
});

test('the query asks for the games of one platform, released in the region, a page at a time', () => {
  const b = parseBrowseQuery({ platform: '8', region: 'eu', page: '2' });
  const query = buildGamesQuery(b, []);
  assert.match(query, /where platforms = \(8\) & game_type = \(0,4,8,9,10,11\)/);
  assert.match(query, /release_dates\.platform = 8 & release_dates\.release_region = \(1,8\)/);
  assert.match(query, /sort total_rating_count desc;/);
  assert.match(query, /limit 48; offset 48;/);
  assert.doesNotMatch(query, /id !=/);

  const all = buildGamesWhere(parseBrowseQuery({ platform: '8', region: 'all', sort: 'az' }), []);
  assert.doesNotMatch(all, /release_region/);
});

test('the games owned can be left out, and a title is matched without breaking the query', () => {
  const b = parseBrowseQuery({ platform: '8', hide_owned: '1', q: 'Tom "Raider" \\' });
  const where = buildGamesWhere(b, [12, 34]);
  assert.match(where, /& id != \(12,34\)/);
  assert.match(where, /& name ~ \*"Tom \\"Raider\\" \\\\"\*/);
  assert.doesNotMatch(buildGamesWhere(b, []), /id !=/, 'nothing owned, nothing to leave out');
  assert.doesNotMatch(buildGamesWhere({ ...b, hideOwned: false }, [12]), /id !=/);
});

test('a game counts as released in a region only by a release on that very platform', () => {
  const game = { release_dates: [{ platform: 8, release_region: 5 }, { platform: 9, release_region: 1 }] };
  assert.equal(releasedIn(game, 8, 'eu'), false, 'out in Japan on PS2, in Europe on PS3 only');
  assert.equal(releasedIn(game, 8, 'jp'), true);
  assert.equal(releasedIn(game, 8, 'all'), true);
  assert.equal(releasedIn({ release_dates: [{ platform: 8, release_region: 8 }] }, 8, 'na'), true, 'a worldwide release counts everywhere');
  assert.equal(releasedIn({}, 8, 'eu'), false);
});

test('a copy is on the platform whatever name it was filed under', () => {
  const ps2 = { name: 'PlayStation 2', abbreviation: 'PS2', alternative_name: 'PS2' };
  assert.equal(onPlatform('PlayStation 2', ps2), true);
  assert.equal(onPlatform(' playstation  2 ', ps2), true);
  assert.equal(onPlatform('ps2', ps2), true);
  assert.equal(onPlatform('PlayStation 3', ps2), false);
  assert.equal(onPlatform('', ps2), false);
  assert.equal(onPlatform(undefined, ps2), false);
});
