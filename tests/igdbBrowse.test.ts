import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrowseQuery, buildGamesQuery, buildGamesWhere, releasedIn, onPlatform } from '../plugins/games/igdbBrowse';

test('the address is read into a browse, anything odd falling back to the defaults', () => {
  assert.deepEqual(parseBrowseQuery({}), { platform: null, region: 'eu', sort: 'popular', q: '', hideOwned: false, hideWished: false, page: 1 });
  assert.deepEqual(
    parseBrowseQuery({ platform: '8', region: 'jp', sort: 'az', q: '  Ico ', hide_owned: '1', hide_wished: '1', page: '3' }),
    { platform: 8, region: 'jp', sort: 'az', q: 'Ico', hideOwned: true, hideWished: true, page: 3 }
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

test('the games wished can be left out too, on their own or with the owned ones', () => {
  const b = parseBrowseQuery({ platform: '8' });
  assert.doesNotMatch(buildGamesWhere(b, [12], [56]), /id !=/, 'neither toggle on');
  assert.match(buildGamesWhere({ ...b, hideWished: true }, [12], [56]), /& id != \(56\);/);
  assert.match(buildGamesWhere({ ...b, hideOwned: true }, [12], [56]), /& id != \(12\);/);
  assert.match(buildGamesWhere({ ...b, hideOwned: true, hideWished: true }, [12, 56], [56, 78]), /& id != \(12,56,78\);/);
});

test('the wishes that count for a console: on it, or on no console in particular', async () => {
  const { wishedIds } = await import('../plugins/games/browseRoute');
  const ps2 = { name: 'PlayStation 2', abbreviation: 'PS2' };
  assert.deepEqual(wishedIds([
    { title: 'Okami', source: 'igdb', source_id: '77', platform: 'PlayStation 2' },
    { title: 'Ico', igdb_id: 5, platform: 'other' },
    { title: 'Rez', igdb_id: 9 },
    { title: 'Okami HD', source: 'igdb', source_id: '78', platform: 'PS4' },
    { title: 'Kuon', platform: 'PS2' },
    { title: 'PS2 Fat', item_kind: 'console', source: 'igdb', source_id: '8', platform: 'PS2' }
  ], ps2), [77, 5, 9]);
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

test('the shelf is sorted out for the console browsed: copies here, and the other consoles a game is on', async () => {
  const { ownedIndex } = await import('../plugins/games/browseRoute');
  const ps2 = { name: 'PlayStation 2', abbreviation: 'PS2' };
  const { ownedFor, idsHere, countHere, titlesHere } = ownedIndex([
    { title: 'Final Fantasy X', source: 'igdb', source_id: '1234', platform: 'PlayStation 2', quantity: 2 },
    { title: 'Final Fantasy X', igdb_id: 1234, platform: 'PS3' },
    { title: 'Okami', source: 'igdb', source_id: '77', platform: 'Wii' },
    { title: 'Ico', sort_title: 'ico', platform: 'ps2' },
    { title: 'PlayStation 2 Slim', item_kind: 'console', source: 'igdb', source_id: '8', platform: 'PlayStation 2' }
  ], ps2);
  assert.deepEqual(idsHere, [1234], 'only what is on this console is left out when hiding the owned');
  assert.equal(countHere, 2, 'Final Fantasy X and Ico, the copy entered by hand counted by its title');
  assert.deepEqual(titlesHere, ['Ico'], 'the copy entered by hand, to be found on IGDB by its title when hiding the owned');
  assert.deepEqual(ownedFor({ id: '1234', title: 'Final Fantasy X' }), { here: 2, exact: true, elsewhere: ['PS3'] });
  assert.deepEqual(ownedFor({ id: '77', title: 'Okami' }), { here: 0, exact: false, elsewhere: ['Wii'] });
  assert.deepEqual(ownedFor({ id: '5', title: 'ICO' }), { here: 1, exact: false, elsewhere: [] }, 'entered by hand: by title');
  assert.equal(ownedFor({ id: '8', title: 'PlayStation 2 Slim' }), null, 'a console is not a game');
});

test('an add started from the list comes back to that very page, without the last add notice', async () => {
  const { browseReturnPath } = await import('../plugins/games/browseRoute');
  assert.equal(
    browseReturnPath('/browse-games?platform=8&region=eu&page=3&added=Ico&qty=2'),
    '/browse-games?platform=8&region=eu&page=3'
  );
  assert.equal(browseReturnPath('/dvinyl/browse-games?platform=8'), '/dvinyl/browse-games?platform=8');
  assert.equal(browseReturnPath('/browse-games'), '/browse-games');
  assert.equal(browseReturnPath('/browse-games?platform=8&added=Ico&wish=1'), '/browse-games?platform=8');
  assert.equal(browseReturnPath('/browse-games?platform=8&added=Ico&quick=1'), '/browse-games?platform=8');
});

test('a wish entered by hand counts by its title, on this console or on none', async () => {
  const { wishedTitles } = await import('../plugins/games/browseRoute');
  const ps2 = { name: 'PlayStation 2', abbreviation: 'PS2' };
  assert.deepEqual(wishedTitles([
    { title: 'Kuon', platform: 'PS2' },
    { title: 'Rule of Rose' },
    { title: 'Okami', source: 'igdb', source_id: '77', platform: 'PS2' },
    { title: 'Bayonetta', platform: 'PS3' },
    { title: 'PS2 Slim', item_kind: 'console', platform: 'PS2' }
  ], ps2), ['Kuon', 'Rule of Rose']);
});

test('the games entered by hand are looked up on IGDB by title, on the console browsed', async () => {
  const { buildTitleLookup, idsMatchingTitles } = await import('../plugins/games/igdbBrowse');
  assert.equal(
    buildTitleLookup(29, ['Vectorman', 'The Lion King', 'Say "hi"']),
    'fields name; where platforms = (29) & (name ~ *"Vectorman"* | name ~ *"vectorman"* | name ~ *"The Lion King"* | name ~ *"lion king"* | name ~ *"Say \\"hi\\""* | name ~ *"say \\"hi\\""*); limit 500;'
  );
  assert.deepEqual(
    idsMatchingTitles([
      { id: 1, name: 'Vectorman' },
      { id: 2, name: 'Vectorman 2' },
      { id: 3, name: 'Lion King, The' },
      { id: 4, name: 'The Lion King' },
      { id: 5, name: 'ALTERED BEAST' }
    ], ['Vectorman', 'The Lion King', 'Altered Beast']),
    [1, 4, 5],
    'the same title as the "Owned" badge reads, not a sequel that starts the same'
  );
});

test('the owned games the list does not show are counted with the same filters, switches aside', async () => {
  const { buildInListWhere } = await import('../plugins/games/igdbBrowse');
  const b = { ...parseBrowseQuery({ platform: '29', region: 'eu', q: 'rage' }), hideOwned: true, hideWished: true };
  const where = buildInListWhere(b, [1652, 16033, 3166, 1652]);
  assert.match(where, /^where platforms = \(29\) & .*release_region = \(1,8\).* & name ~ \*"rage"\* & id = \(1652,16033,3166\);$/);
  assert.doesNotMatch(where, /id !=/, 'the switches do not hide what is being counted');
});

test('after a quick add to the collection, the copy just added is found to rate its condition', async () => {
  const { justAddedEditPath } = await import('../plugins/games/browseRoute');
  const md = { name: 'Sega Mega Drive/Genesis', abbreviation: 'Genesis/MegaDrive' };
  const items = [
    { _id: 'old', title: 'VectorMan', platform: 'Sega Mega Drive/Genesis', added_at: new Date('2026-01-01') },
    { _id: 'new', title: 'VectorMan', platform: 'Sega Mega Drive/Genesis', added_at: new Date('2026-12-13') },
    { _id: 'snes', title: 'VectorMan', platform: 'SNES', added_at: new Date('2026-12-14') },
    { _id: 'wish', title: 'VectorMan', platform: 'Sega Mega Drive/Genesis', in_wishlist: true, added_at: new Date('2026-12-15') }
  ];
  assert.equal(justAddedEditPath(items, 'VectorMan', md, '/game'), '/game/edit/new');
  assert.equal(justAddedEditPath(items, 'Kid Chameleon', md, '/game'), '');
});

test('after a quick add made in the background, the card learns how many copies it now has here', async () => {
  const { quickAddResult } = await import('../plugins/games/browseRoute');
  const md = { name: 'Sega Mega Drive/Genesis', abbreviation: 'Genesis/MegaDrive' };
  const items = [
    { _id: 'a', title: 'VectorMan', source: 'igdb', source_id: '16033', platform: 'Sega Mega Drive/Genesis', quantity: 1, added_at: new Date('2026-01-01') },
    { _id: 'b', title: 'VectorMan', source: 'igdb', source_id: '16033', platform: 'Sega Mega Drive/Genesis', quantity: 1, added_at: new Date('2026-12-13') }
  ];
  assert.deepEqual(quickAddResult(items, { id: '16033', title: 'VectorMan' }, md, '/game', true), { here: 2, exact: true, editPath: '/game/edit/b' });
  assert.deepEqual(quickAddResult(items, { id: '16033', title: 'VectorMan' }, md, '/game', false), { here: 2, exact: true, editPath: '' }, 'no condition to rate, no link');
  assert.deepEqual(quickAddResult([], { id: '1', title: 'Ico' }, md, '/game', true), { here: 0, exact: false, editPath: '' });
});
