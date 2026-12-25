import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, exportInstance, itemByTitle, setupAdmin } from './fixtures';

const backend = backendFor('shelves_lists');

const cellsOf = (piece: any) => piece.cells.map((c: any) => [c.name, c.key, c.row, c.column]);

describe('shelves', { skip: !backend }, () => {
  let app: App;
  let admin: Client;

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
  });
  after(async () => { await app?.stop(); });

  it('files a typed location on a shelf, creating it once and keeping its first spelling', async () => {
    // A new location goes into the first piece with room left, which grows a row for it.
    await addMusic(admin, { title: 'One', artist: 'A', location: 'Shelf A' });
    await addMusic(admin, { title: 'Two', artist: 'A', location: '  shelf   A ' });
    await addMusic(admin, { title: 'Three', artist: 'A', location: 'Shelf B' });
    await addMusic(admin, { title: 'Loose', artist: 'A' });

    const dump = await exportInstance(admin);
    assert.equal(itemByTitle(dump, 'One').location, 'Shelf A');
    assert.equal(itemByTitle(dump, 'Two').location, 'Shelf A');
    assert.equal(itemByTitle(dump, 'Three').location, 'Shelf B');
    assert.equal(itemByTitle(dump, 'Loose').location, '');
    assert.deepEqual(
      dump.furniture.map(piece => [piece.name, piece.layout, piece.columns, piece.rows, piece.order, cellsOf(piece)]),
      [['Shelf A', 'cubes', 1, 2, 100, [['Shelf A', 'shelf a', 0, 0], ['Shelf B', 'shelf b', 1, 0]]]]
    );
  });

  it('builds furniture and lays its compartments out in reading order', async () => {
    let reply = await admin.postJson('/shelf/furniture', { name: ' Billy ', layout: 'rows' });
    assert.equal(reply.status, 200);
    const id = reply.json().id;
    assert.equal((await admin.postJson('/shelf/furniture', { name: '' })).status, 400);

    reply = await admin.postJson(`/shelf/furniture/${id}`, {
      name: 'Billy', layout: 'rows', columns: 2, cells: [{ name: 'Top' }, { name: 'Middle' }, { name: 'Bottom', capacity: 30 }]
    });
    assert.deepEqual(reply.json(), { success: true, renamed: 0, moved: 0 });

    const billy = (await exportInstance(admin)).furniture.find(piece => piece.name === 'Billy');
    assert.equal(billy.layout, 'rows');
    assert.equal(billy.columns, 2);
    assert.equal(billy.rows, 2, 'enough rows for the compartments, the default height kept');
    assert.deepEqual(cellsOf(billy), [['Top', 'top', 0, 0], ['Middle', 'middle', 0, 1], ['Bottom', 'bottom', 1, 0]]);
    assert.equal(billy.cells[2].capacity, 30);
  });

  it('refuses a compartment named twice, here or in another piece', async () => {
    const billy = (await exportInstance(admin)).furniture.find(piece => piece.name === 'Billy');
    let reply = await admin.postJson(`/shelf/furniture/${billy._id}`, { name: 'Billy', cells: [{ name: 'Top' }, { name: 'TOP' }] });
    assert.equal(reply.status, 409);
    assert.equal(reply.json().error, 'duplicate_shelf');
    reply = await admin.postJson(`/shelf/furniture/${billy._id}`, { name: 'Billy', cells: [{ name: 'shelf a' }] });
    assert.equal(reply.status, 409);
    assert.deepEqual(reply.json(), { success: false, error: 'shelf_elsewhere', furniture: 'Shelf A' });
  });

  it('moves items onto a shelf and follows a renamed compartment', async () => {
    let dump = await exportInstance(admin);
    const ids = ['One', 'Loose'].map(title => String(itemByTitle(dump, title)._id));
    let reply = await admin.postJson('/shelf/move', { ids: [...ids, 'bogus'], location: 'top' });
    assert.deepEqual(reply.json(), { success: true, moved: 2, matched: 2, location: 'Top' });

    const billy = dump.furniture.find(piece => piece.name === 'Billy');
    reply = await admin.postJson(`/shelf/furniture/${billy._id}`, {
      name: 'Billy', columns: 2,
      cells: [{ name: 'Upper', from: 'top' }, { name: 'Middle', from: 'middle' }, { name: 'Bottom', from: 'bottom', capacity: 30 }]
    });
    assert.deepEqual(reply.json(), { success: true, renamed: 1, moved: 2 });

    dump = await exportInstance(admin);
    assert.equal(itemByTitle(dump, 'One').location, 'Upper');
    assert.equal(itemByTitle(dump, 'Loose').location, 'Upper');
    assert.equal(itemByTitle(dump, 'Two').location, 'Shelf A');
  });

  it('carries a compartment over to another piece and deletes furniture without touching items', async () => {
    let dump = await exportInstance(admin);
    const shelfA = dump.furniture.find(piece => piece.name === 'Shelf A');
    const billy = dump.furniture.find(piece => piece.name === 'Billy');

    let reply = await admin.postJson('/shelf/cell/move', { key: 'Upper', to: String(shelfA._id) });
    assert.deepEqual(reply.json(), { success: true, moved: true });
    dump = await exportInstance(admin);
    assert.deepEqual(cellsOf(dump.furniture.find(piece => piece.name === 'Shelf A')),
      [['Shelf A', 'shelf a', 0, 0], ['Shelf B', 'shelf b', 1, 0], ['Upper', 'upper', 2, 0]]);
    assert.deepEqual(cellsOf(dump.furniture.find(piece => piece.name === 'Billy')),
      [['Middle', 'middle', 0, 0], ['Bottom', 'bottom', 0, 1]]);

    reply = await admin.postJson(`/shelf/furniture/${shelfA._id}/delete`, {});
    assert.deepEqual(reply.json(), { success: true });
    dump = await exportInstance(admin);
    assert.ok(!dump.furniture.some(piece => piece.name === 'Shelf A'));
    assert.ok(dump.furniture.some(piece => String(piece._id) === String(billy._id)));
    assert.equal(itemByTitle(dump, 'One').location, 'Upper', 'items keep their location');
  });

  it('forgets a place no furniture holds, whatever its spelling, and refuses a real shelf', async () => {
    // 'Upper' went with Shelf A above; a second spelling of it comes from an import.
    await addMusic(admin, { title: 'Stray', artist: 'A', location: 'Middle' });
    let dump = await exportInstance(admin);
    const billy = dump.furniture.find(piece => piece.name === 'Billy');

    let reply = await admin.postJson('/shelf/forget', { key: 'Middle' });
    assert.equal(reply.status, 409);
    assert.equal(reply.json().error, 'shelf_exists');
    assert.equal((await admin.postJson('/shelf/forget', { key: '  ' })).status, 400);

    reply = await admin.postJson('/shelf/forget', { key: ' UPPER ' });
    assert.deepEqual(reply.json(), { success: true, cleared: 2 });
    dump = await exportInstance(admin);
    assert.equal(itemByTitle(dump, 'One').location, '');
    assert.equal(itemByTitle(dump, 'Loose').location, '');
    assert.equal(itemByTitle(dump, 'Stray').location, 'Middle');

    // Removing a shelf with the box ticked takes its items off it; renamed shelves keep theirs.
    reply = await admin.postJson(`/shelf/furniture/${billy._id}`, {
      name: 'Billy', columns: 2, clearRemoved: true,
      cells: [{ name: 'Lower', from: 'bottom' }]
    });
    assert.deepEqual(reply.json(), { success: true, renamed: 1, moved: 0, cleared: 1 });
    dump = await exportInstance(admin);
    assert.equal(itemByTitle(dump, 'Stray').location, '');
  });

  it('deletes furniture and, when asked, takes its items off it', async () => {
    let reply = await admin.postJson('/shelf/furniture', { name: 'Loft' });
    const loft = reply.json().id;
    await admin.postJson(`/shelf/furniture/${loft}`, { name: 'Loft', cells: [{ name: 'Attic' }] });
    await addMusic(admin, { title: 'Kept', artist: 'A', location: 'attic' });
    await addMusic(admin, { title: 'Elsewhere', artist: 'A', location: 'Lower' });

    reply = await admin.postJson(`/shelf/furniture/${loft}/delete`, { clearItems: true });
    assert.deepEqual(reply.json(), { success: true, cleared: 1 });
    const dump = await exportInstance(admin);
    assert.equal(itemByTitle(dump, 'Kept').location, '');
    assert.equal(itemByTitle(dump, 'Elsewhere').location, 'Lower', 'other furniture untouched');
  });
});

describe('lists', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  const ids: Record<string, string> = {};

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    for (const title of ['Alpha', 'Beta', 'Gamma']) await addMusic(admin, { title, artist: 'X' });
    await addMusic(admin, {
      title: 'With Tracks', artist: 'Y',
      tracklist_json: JSON.stringify([{ position: 'A1', title: 'Opening', duration: '3:00' }, { position: 'A2', title: 'Closing', duration: '4:00' }])
    });
    for (const item of (await exportInstance(admin)).albums) ids[item.title] = String(item._id);
  });
  after(async () => { await app?.stop(); });

  const listNamed = async (name: string) => (await exportInstance(admin)).lists.find(list => list.name === name);

  it('creates a list and adds each item once, ignoring unknown ids', async () => {
    let reply = await admin.postJson('/lists', { name: '  Favourites ', description: 'Best ones' });
    const { list } = reply.json();
    assert.deepEqual({ ...list, id: undefined }, { id: undefined, name: 'Favourites', kind: 'items', count: 0 });
    assert.equal((await admin.postJson('/lists', { name: '' })).status, 400);

    reply = await admin.postJson(`/api/lists/${list.id}/add`, {
      items: [ids.Alpha, ids.Beta, ids.Alpha, '0123456789abcdef01234567', 'nope']
    });
    assert.deepEqual(reply.json(), { success: true, added: 2, count: 2 });
    reply = await admin.postJson(`/api/lists/${list.id}/add`, { items: [ids.Beta, ids.Gamma] });
    assert.deepEqual(reply.json(), { success: true, added: 1, count: 3 });

    const stored = await listNamed('Favourites');
    assert.equal(stored.kind, 'items');
    assert.equal(stored.description, 'Best ones');
    assert.deepEqual(stored.entries.map((e: any) => String(e.item)), [ids.Alpha, ids.Beta, ids.Gamma]);

    reply = await admin.get(`/api/lists?item=${ids.Beta}`);
    assert.deepEqual(reply.json(), { success: true, lists: [{ id: list.id, name: 'Favourites', count: 3, contains: true }] });
  });

  it('reorders by entry id and refuses a stale order', async () => {
    const stored = await listNamed('Favourites');
    const entryIds = stored.entries.map((e: any) => String(e._id));
    let reply = await admin.postJson(`/api/lists/${stored._id}/reorder`, { order: [...entryIds].reverse() });
    assert.deepEqual(reply.json(), { success: true });
    assert.deepEqual((await listNamed('Favourites')).entries.map((e: any) => String(e.item)), [ids.Gamma, ids.Beta, ids.Alpha]);
    assert.deepEqual((await listNamed('Favourites')).entries.map((e: any) => String(e._id)), [...entryIds].reverse(),
      'entries keep their own ids through a reorder');

    reply = await admin.postJson(`/api/lists/${stored._id}/reorder`, { order: entryIds.slice(1) });
    assert.equal(reply.status, 409);
  });

  it('removes an entry, and drops a deleted item from every list', async () => {
    const stored = await listNamed('Favourites');
    let reply = await admin.postJson(`/api/lists/${stored._id}/remove`, { item: ids.Beta });
    assert.deepEqual(reply.json(), { success: true });
    await admin.delete(`/api/album/${ids.Gamma}`);
    assert.deepEqual((await listNamed('Favourites')).entries.map((e: any) => String(e.item)), [ids.Alpha]);
  });

  it('keeps track lists apart and points at tracks by their own id', async () => {
    const reply = await admin.postJson('/lists', { name: 'Mixtape', kind: 'tracks' });
    const { list } = reply.json();
    assert.equal(list.kind, 'tracks');

    const tracks = (await exportInstance(admin)).albums.find(item => item.title === 'With Tracks').tracklist;
    assert.deepEqual(tracks.map((t: any) => [t.position, t.title, t.duration]), [['A1', 'Opening', '3:00'], ['A2', 'Closing', '4:00']]);
    assert.ok(tracks.every((t: any) => /^[0-9a-f]{24}$/.test(String(t._id))), 'tracks get their own id');

    let added = await admin.postJson(`/api/lists/${list.id}/add`, { item: ids['With Tracks'], track: String(tracks[1]._id) });
    assert.deepEqual(added.json(), { success: true, added: 1, count: 1 });
    added = await admin.postJson(`/api/lists/${list.id}/add`, { item: ids['With Tracks'], track: String(tracks[1]._id) });
    assert.deepEqual(added.json(), { success: true, added: 0, count: 1 });

    const listing = await admin.get(`/api/lists?kind=tracks&item=${ids['With Tracks']}&track=${tracks[1]._id}`);
    assert.deepEqual(listing.json().lists.map((l: any) => [l.name, l.count, l.contains]), [['Mixtape', 1, true]]);
    const items = await admin.get('/api/lists');
    assert.deepEqual(items.json().lists.map((l: any) => l.name), ['Favourites']);
  });

  it('finds a compilation and its track by the artist of that track alone', async () => {
    await addMusic(admin, {
      title: 'Sampler', artist: 'Various',
      tracklist_json: JSON.stringify([{ position: 'A1', title: 'First', artist: 'Wim Mertens' }, { position: 'A2', title: 'Second', artist: 'Philip Glass' }, { position: 'A3', title: 'Third' }])
    });
    const sampler = (await exportInstance(admin)).albums.find(item => item.title === 'Sampler');
    assert.deepEqual(sampler.tracklist.map((t: any) => t.artist), ['Wim Mertens', 'Philip Glass', undefined]);

    assert.match((await admin.get('/collection?search=mertens')).text, /Sampler/);
    assert.doesNotMatch((await admin.get('/collection?search=mertens')).text, /With Tracks/);
    assert.match((await admin.get(`/album/${sampler._id}`)).text, /Philip Glass/);

    const list = await listNamed('Mixtape');
    const found = (await admin.get(`/api/lists/${list._id}/candidates?q=glass`)).json().results;
    assert.deepEqual(found.map((r: any) => [r.trackTitle, r.creator, r.title]), [['Second', 'Philip Glass', 'Sampler']]);
  });

  it('sorts the page of lists, and remembers the order picked', async () => {
    for (const name of ['Sort 10', 'sort 2', 'Sort 1']) await admin.postForm('/lists', { name, kind: 'items' });
    const order = async (query = '') => {
      const page = await admin.get(`/lists${query}`);
      assert.equal(page.status, 200);
      return [...page.text.matchAll(/>\s*(sort \d+)\s*</gi)].map(match => match[1]);
    };
    assert.deepEqual(await order('?sort=name'), ['Sort 1', 'sort 2', 'Sort 10']);
    assert.deepEqual(await order(), ['Sort 1', 'sort 2', 'Sort 10']);
    assert.deepEqual(await order('?sort=created'), ['Sort 1', 'sort 2', 'Sort 10']);
    assert.deepEqual(await order('?sort=nonsense'), ['Sort 1', 'sort 2', 'Sort 10']);

    const first = await listNamed('Sort 10');
    await admin.postForm(`/lists/${first._id}/edit`, { name: 'Sort 10', description: 'touched' });
    assert.deepEqual(await order('?sort=updated'), ['Sort 10', 'Sort 1', 'sort 2']);

    // Arranged by hand: every list named once, and moving one is not a change to it.
    const all = (await exportInstance(admin)).lists;
    const wanted = ['sort 2', 'Sort 10', 'Sort 1'].map(name => all.find((l: any) => l.name === name));
    const ids = [...wanted, ...all.filter((l: any) => !wanted.includes(l))].map((l: any) => String(l._id));
    assert.equal((await admin.postJson('/api/lists/reorder', { order: ids.slice(1) })).status, 409);
    assert.equal((await admin.postJson('/api/lists/reorder', { order: [ids[0], ...ids.slice(0, -1)] })).status, 409);
    assert.equal((await admin.postJson('/api/lists/reorder', { order: ids })).status, 200);
    assert.deepEqual(await order('?sort=custom'), ['sort 2', 'Sort 10', 'Sort 1']);
    assert.deepEqual(await order('?sort=updated'), ['Sort 10', 'Sort 1', 'sort 2']);
    assert.equal((await listNamed('Sort 1')).position, 2);
    // A list made since comes first.
    await admin.postForm('/lists', { name: 'Sort 7', kind: 'items' });
    assert.deepEqual(await order('?sort=custom'), ['Sort 7', 'sort 2', 'Sort 10', 'Sort 1']);

    for (const name of ['Sort 10', 'sort 2', 'Sort 1', 'Sort 7']) {
      await admin.postForm(`/lists/${(await listNamed(name))._id}/delete`, {});
    }
  });

  it('deletes a list', async () => {
    const stored = await listNamed('Mixtape');
    const reply = await admin.postForm(`/lists/${stored._id}/delete`, {});
    assert.equal(reply.location, '/lists');
    assert.equal(await listNamed('Mixtape'), undefined);
  });
});
