import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, eventually, exportInstance, itemByTitle, saveItem, setupAdmin, titles } from './fixtures';

const backend = backendFor('items');

describe('item lifecycle', { skip: !backend }, () => {
  let app: App;
  let admin: Client;

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
  });
  after(async () => { await app?.stop(); });

  it('stores a manual add with typed values and derived fields', async () => {
    const reply = await addMusic(admin, {
      title: 'The Dark Side of the Moon',
      artist: 'Pink Floyd',
      year: '1973',
      genres: 'Rock, Psychedelic',
      styles: 'Prog Rock',
      discogs_id: '1873013',
      label: 'Harvest',
      location: 'Shelf A',
      comments: 'First pressing',
      quantity: '2'
    });
    assert.equal(reply.location, '/collection?type=music');

    const dump = await exportInstance(admin);
    const item = itemByTitle(dump, 'The Dark Side of the Moon');
    const [user] = dump.users;
    const [collection] = dump.collections;

    assert.equal(item.kind, 'Music');
    assert.equal(item.sort_title, 'dark side of the moon');
    assert.equal(item.artist, 'Pink Floyd');
    // The year stays the text the form posted, while the plugin's id field is a number.
    assert.equal(item.year, '1973');
    assert.equal(item.discogs_id, 1873013);
    assert.deepEqual(item.genres, ['Rock', 'Psychedelic']);
    assert.equal(item.genre, 'Rock');
    assert.deepEqual(item.styles, ['Prog Rock']);
    assert.equal(item.label, 'Harvest');
    assert.equal(item.location, 'Shelf A');
    assert.equal(item.comments, 'First pressing');
    assert.equal(item.quantity, 2);
    assert.equal(item.in_wishlist, false);
    assert.equal(item.media_type, 'vinyl');
    assert.deepEqual(item.images, []);
    assert.equal(item.cover_image, '');
    assert.equal(item.barcode, '');
    assert.equal(item.barcode_locked, false);
    assert.equal(item.source, '');
    assert.equal(item.source_id, '');
    assert.equal(String(item.owner), String(user._id));
    assert.equal(String(item.collection), String(collection._id));
    assert.ok(!Number.isNaN(Date.parse(item.added_at)));
  });

  it('merges a duplicate add into the existing item, ignoring case', async () => {
    await addMusic(admin, { title: 'the dark side of the moon', artist: 'PINK FLOYD', quantity: '1' });
    const dump = await exportInstance(admin);
    const item = itemByTitle(dump, 'The Dark Side of the Moon');
    assert.equal(item.quantity, 3);
    assert.equal(dump.albums.length, 1);
  });

  it('keeps another format or another variant apart', async () => {
    await addMusic(admin, { title: 'The Dark Side of the Moon', artist: 'Pink Floyd', media_type: 'cd' });
    await addMusic(admin, { title: 'The Dark Side of the Moon', artist: 'Pink Floyd', variant_color: 'Clear' });

    const dump = await exportInstance(admin);
    const copies = dump.albums.filter(item => item.title === 'The Dark Side of the Moon');
    assert.deepEqual(
      copies.map(item => [item.media_type, item.variant_color ?? '', item.in_wishlist, item.quantity]).sort(),
      [['cd', '', false, 1], ['vinyl', '', false, 3], ['vinyl', 'Clear', false, 1]].sort()
    );
  });

  it('keeps a wishlist add apart from the owned copy, and lists a wish once', async () => {
    const wish = await addMusic(admin, { title: 'The Dark Side of the Moon', artist: 'Pink Floyd', in_wishlist: 'true' });
    assert.equal(wish.location, '/wishlist');
    await addMusic(admin, { title: 'the dark side of the moon', artist: 'pink floyd', in_wishlist: 'true' });
    const dump = await exportInstance(admin);
    const vinyl = dump.albums.find(item =>
      item.title === 'The Dark Side of the Moon' && item.media_type === 'vinyl' && !item.variant_color && !item.in_wishlist);
    assert.equal(vinyl.quantity, 3, 'the owned copy is left alone');
    const wishes = dump.albums.filter(item => item.in_wishlist);
    assert.deepEqual(wishes.map(item => [item.title, item.quantity]), [['The Dark Side of the Moon', 1]]);

    const fresh = await addMusic(admin, { title: 'Faith', artist: 'The Cure', in_wishlist: 'true' });
    assert.equal(fresh.location, '/wishlist');
    assert.equal(itemByTitle(await exportInstance(admin), 'Faith').in_wishlist, true);
  });

  it('backfills the external id of an item first added without one', async () => {
    await addMusic(admin, { title: 'Disintegration', artist: 'The Cure' });
    await addMusic(admin, { title: 'Disintegration', artist: 'The Cure', discogs_id: '367084', barcode: '042283935325' });
    const item = itemByTitle(await exportInstance(admin), 'Disintegration');
    assert.equal(item.quantity, 2);
    assert.equal(item.discogs_id, 367084);
    assert.equal(item.barcode, '042283935325');
  });

  it('adds a separate entry for every save once merging is turned off', async () => {
    await enableModules(admin, ['music'], { mergeDuplicates: false });
    await addMusic(admin, { title: 'Pornography', artist: 'The Cure' });
    await addMusic(admin, { title: 'Pornography', artist: 'The Cure' });
    await enableModules(admin, ['music']);
    const dump = await exportInstance(admin);
    assert.equal(dump.albums.filter(item => item.title === 'Pornography').length, 2);
  });

  it('edits in place: new sort title, kept date, cleared fields, edit stamp', async () => {
    const before = itemByTitle(await exportInstance(admin), 'Disintegration');
    const reply = await saveItem(admin, 'music', {
      mongo_id: String(before._id),
      title: 'The Head on the Door',
      artist: 'The Cure',
      media_type: 'vinyl',
      tracklist_json: '[]',
      discogs_id: '',
      barcode: '',
      label: 'Fiction',
      quantity: '5',
      return_to: '/collection?type=music&page=2'
    });
    assert.equal(reply.status, 302);
    assert.equal(
      reply.location,
      `/album/${before._id}?from=${encodeURIComponent('/collection?type=music&page=2')}`
    );

    const dump = await exportInstance(admin);
    const item = itemByTitle(dump, 'The Head on the Door');
    assert.equal(String(item._id), String(before._id));
    assert.equal(item.sort_title, 'head on the door');
    assert.equal(item.quantity, 5, 'an edit sets the quantity rather than adding to it');
    assert.equal(item.added_at, before.added_at);
    assert.equal(item.label, 'Fiction');
    assert.equal(item.barcode, '');
    assert.ok(!('discogs_id' in item), 'an emptied id field is removed, not stored blank');
    assert.equal(String(item.modified_by), String(dump.users[0]._id));
    assert.ok(item.modified_at);
  });

  it('refuses an edit naming no item of the active collection', async () => {
    const reply = await saveItem(admin, 'music', {
      mongo_id: '0123456789abcdef01234567',
      title: 'Ghost',
      artist: 'Nobody',
      media_type: 'vinyl',
      tracklist_json: '[]'
    });
    assert.equal(reply.status, 404);
    assert.ok(!titles(await exportInstance(admin)).includes('Ghost'));
  });

  it('moves an item between the wishlist and the collection', async () => {
    const id = String(itemByTitle(await exportInstance(admin), 'The Head on the Door')._id);

    let reply = await admin.postJson(`/api/album/${id}/move-to-wishlist`, {});
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json(), { success: true });
    assert.equal(itemByTitle(await exportInstance(admin), 'The Head on the Door').in_wishlist, true);

    reply = await admin.postJson(`/api/album/${id}/move-to-collection`, {});
    assert.deepEqual(reply.json(), { success: true });
    assert.equal(itemByTitle(await exportInstance(admin), 'The Head on the Door').in_wishlist, false);

    reply = await admin.postJson('/api/album/0123456789abcdef01234567/move-to-wishlist', {});
    assert.equal(reply.status, 404);
  });

  it('deletes one item, then a selection, leaving the wishlist alone', async () => {
    let dump = await exportInstance(admin);
    const head = String(itemByTitle(dump, 'The Head on the Door')._id);

    let reply = await admin.delete(`/api/album/${head}`);
    assert.equal(reply.status, 200);
    assert.equal(reply.json().success, true);
    reply = await admin.delete(`/api/album/${head}`);
    assert.equal(reply.status, 404);

    dump = await exportInstance(admin);
    const pornography = dump.albums.filter(item => item.title === 'Pornography').map(item => String(item._id));
    const wished = dump.albums.find(item => item.in_wishlist);
    reply = await admin.postJson('/api/collection/delete-selected', {
      ids: [...pornography, pornography[0], String(wished._id), 'not-an-id']
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json(), { success: true, deleted: 2, failed: 1 });

    dump = await exportInstance(admin);
    assert.ok(!titles(dump).includes('Pornography'));
    assert.ok(dump.albums.some(item => item.in_wishlist), 'the wishlist entry survives a collection selection');

    reply = await admin.postJson('/api/collection/delete-selected', { ids: [] });
    assert.equal(reply.status, 400);
  });

  it('leaves exactly the items the steps above kept', async () => {
    const dump = await exportInstance(admin);
    assert.deepEqual(titles(dump), [
      'Faith',
      'The Dark Side of the Moon',
      'The Dark Side of the Moon',
      'The Dark Side of the Moon',
      'The Dark Side of the Moon'
    ]);
  });

  it('says why a record typed in by hand cannot be refreshed, instead of failing', async () => {
    await addMusic(admin, { title: 'Typed by hand', artist: 'Nobody' });
    const item = itemByTitle(await exportInstance(admin), 'Typed by hand');
    const reply = await admin.postJson(`/api/album/${item._id}/refresh-info`, {});
    assert.equal(reply.status, 422);
    assert.match(reply.json().error, /added by hand.*Discogs ID/);
  });

  it('keeps two releases sharing a title and an artist apart, in the collection, the wishlist and a CSV import', async () => {
    const thunderdome = { title: 'Thunderdome IV', artist: 'Various', media_type: 'cd' };
    const entries = async (wished: boolean) => (await exportInstance(admin)).albums
      .filter(item => item.title === 'Thunderdome IV' && item.in_wishlist === wished)
      .map(item => [item.discogs_id, item.quantity])
      .sort((a, b) => a[0] - b[0]);

    await addMusic(admin, { ...thunderdome, discogs_id: '2429808' });
    await addMusic(admin, { ...thunderdome, discogs_id: '87173' });
    assert.deepEqual(await entries(false), [[87173, 1], [2429808, 1]]);
    await addMusic(admin, { ...thunderdome, discogs_id: '87173' });
    assert.deepEqual(await entries(false), [[87173, 2], [2429808, 1]], 'the same release still adds up');

    for (const discogs_id of ['2429808', '87173', '87173']) {
      await addMusic(admin, { ...thunderdome, discogs_id, in_wishlist: 'true' });
    }
    assert.deepEqual(await entries(true), [[87173, 1], [2429808, 1]]);

    const importRows = async (last: string) => {
      const reply = await admin.postJson('/import/csv', {
        csv: `Title;Artist;Release\nThunderdome IV;Various;87173\nThunderdome IV;Various;55501\n${last};Various;`,
        plugin: 'music', delimiter: ';',
        mapping: {
          title: { source: 'column', column: 'Title' }, artist: { source: 'column', column: 'Artist' },
          discogs_id: { source: 'column', column: 'Release' }, media_type: { source: 'const', value: 'cd' }
        }
      });
      assert.equal(reply.status, 202, reply.text);
      await eventually(() => exportInstance(admin), dump => dump.albums.some(item => item.title === last), last);
    };
    await importRows('Import one');
    await importRows('Import two');
    assert.deepEqual(await entries(false), [[55501, 1], [87173, 2], [2429808, 1]]);
  });

  it('keeps two LEGO sets sharing a name apart', async () => {
    await enableModules(admin, ['music', 'lego']);
    const add = (set_num: string) => saveItem(admin, 'lego', { title: 'Fire Station', theme: 'City', format: 'built', set_num });
    for (const number of ['', '60004-1', '60110-1', '60110-1', '60110']) assert.equal((await add(number)).status, 302);
    await enableModules(admin, ['music']);
    const sets = (await exportInstance(admin)).albums.filter(item => item.title === 'Fire Station');
    assert.deepEqual(sets.map(item => [item.set_num, item.quantity]).sort(), [['60004-1', 2], ['60110-1', 3]],
      'the set first added without a number takes the first one given');
  });
});
