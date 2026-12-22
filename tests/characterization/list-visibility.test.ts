import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, exportInstance, login, setupAdmin } from './fixtures';

const backend = backendFor('list_visibility');

describe('items hidden from the members', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  let viewer: Client;
  let editor: Client;
  let everything: string;
  let mix: string;
  let hiddenTrack: string;
  const ids: Record<string, string> = {};

  const member = async (username: string, role: string) => {
    const page = await admin.postForm('/admin/members/create', { username, email: `${username}@example.test`, role });
    const shown = page.text.match(/<code class="text-xl[^"]*">([^<]+)<\/code>/)?.[1];
    assert.ok(shown);
    const password = shown.replace(/&(amp|lt|gt|#34|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', '#34': '"', '#39': "'" } as Record<string, string>)[e]!);
    // A token is dated to the second and refused when older than the account.
    await new Promise(resolve => setTimeout(resolve, 1100));
    return login(app, username, password);
  };
  const itemsOf = async (name: string) =>
    (await exportInstance(admin)).lists.find(list => list.name === name).entries.map((e: any) => String(e.item));

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    await addMusic(admin, { title: 'Shown One', artist: 'Someone', genres: 'Rock', discogs_id: '1' });
    await addMusic(admin, {
      title: 'Hidden Album', artist: 'Hidden Artist', genres: 'Secret', discogs_id: '2', cover_image: 'https://example.test/hidden.jpg',
      tracklist_json: JSON.stringify([{ position: 'A1', title: 'Hidden Song', duration: '3:00' }])
    });
    await addMusic(admin, { title: 'Shown Two', artist: 'Someone', genres: 'Rock', discogs_id: '3' });
    await addMusic(admin, { title: 'Hidden Later', artist: 'Hidden Artist', genres: 'Secret', discogs_id: '4' });
    for (const item of (await exportInstance(admin)).albums) {
      ids[item.title] = String(item._id);
      if (item.title === 'Hidden Album') hiddenTrack = String(item.tracklist[0]._id);
    }
    everything = (await admin.postJson('/lists', { name: 'Everything' })).json().list.id;
    await admin.postJson(`/api/lists/${everything}/add`, { items: [ids['Shown One'], ids['Hidden Album'], ids['Shown Two']] });
    mix = (await admin.postJson('/lists', { name: 'Mix', kind: 'tracks' })).json().list.id;
    await admin.postJson(`/api/lists/${mix}/add`, { item: ids['Hidden Album'], track: hiddenTrack });
    await admin.postForm('/admin/visibility/save', { hiddenGenres: 'Secret' });
    viewer = await member('viewer1', 'viewer');
    editor = await member('editor1', 'editor');
  });
  after(async () => { await app?.stop(); });

  it('stay out of the lists a member reads, and stay in them for the admin', async () => {
    for (const client of [viewer, editor]) {
      for (const url of ['/lists', `/lists/${everything}`, `/lists/${mix}`]) {
        const page = await client.get(url);
        assert.equal(page.status, 200, url);
        assert.doesNotMatch(page.text, /Hidden (Album|Artist|Song)|hidden\.jpg/, url);
        assert.ok(!page.text.includes(ids['Hidden Album']!), url);
      }
      const listed = (await client.get(`/api/lists?item=${ids['Hidden Album']}`)).json().lists;
      assert.deepEqual(listed.map((l: any) => [l.name, l.count, l.contains]), [['Everything', 2, false]]);
    }
    assert.match((await viewer.get(`/lists/${everything}`)).text, /Shown One/);
    assert.match((await admin.get(`/lists/${everything}`)).text, /Hidden Album/);
    assert.match((await admin.get(`/lists/${mix}`)).text, /Hidden Song/);
    assert.equal((await itemsOf('Everything')).length, 3, 'reading a list removed nothing from it');
    assert.equal((await itemsOf('Mix')).length, 1);
  });

  it('are neither offered to an editor nor added by id', async () => {
    assert.deepEqual((await editor.get(`/api/lists/${everything}/candidates?q=hidden`)).json().results, []);
    assert.deepEqual((await editor.get(`/api/lists/${mix}/candidates?q=hidden`)).json().results, []);
    const reply = await editor.postJson(`/api/lists/${everything}/add`, { items: [ids['Hidden Later']] });
    assert.deepEqual(reply.json(), { success: true, added: 0, count: 2 });
    assert.equal((await editor.postJson(`/api/lists/${mix}/add`, { item: ids['Hidden Album'], track: hiddenTrack })).status, 404);
  });

  it('keep their place when an editor arranges the lines they see', async () => {
    const stored = (await exportInstance(admin)).lists.find(list => list.name === 'Everything').entries;
    const entry = (title: string) => String(stored.find((e: any) => String(e.item) === ids[title])._id);
    const order = [entry('Shown Two'), entry('Shown One')];
    assert.equal((await editor.postJson(`/api/lists/${everything}/reorder`, { order: [...order, entry('Hidden Album')] })).status, 409);
    assert.equal((await editor.postJson(`/api/lists/${everything}/reorder`, { order })).status, 200);
    assert.deepEqual(await itemsOf('Everything'), [ids['Shown Two'], ids['Hidden Album'], ids['Shown One']]);
  });

  it('cannot be opened, changed or deleted by an editor who has the id', async () => {
    const id = ids['Hidden Album']!;
    const before = (await exportInstance(admin)).albums.find(item => String(item._id) === id);
    for (const url of [`/album/${id}`, `/album/edit/${id}`, `/album/copy/${id}`, `/album/${id}/label`, `/api/album/${id}/track/${hiddenTrack}/lyrics`]) {
      assert.equal((await editor.get(url)).status, 404, url);
    }
    assert.equal((await editor.postForm('/save-music', { mongo_id: id, title: 'Taken', artist: 'X', media_type: 'vinyl', tracklist_json: '[]' })).status, 404);
    for (const url of [`/api/album/${id}/move-to-wishlist`, `/api/album/${id}/move-to-collection`, `/api/album/${id}/any-edition`, `/api/album/${id}/refresh-info`]) {
      assert.equal((await editor.postJson(url, {})).status, 404, url);
    }
    assert.equal((await editor.postJson(`/api/album/${id}/track/${hiddenTrack}/meta`, { rating: 5 })).status, 404);
    assert.equal((await editor.postJson('/shelf/move', { ids: [id], location: 'Attic' })).json().matched, 0);
    assert.equal((await editor.delete(`/api/album/${id}`)).status, 404);
    assert.deepEqual((await exportInstance(admin)).albums.find(item => String(item._id) === id), before);
  });

  it('are left out of what the estimate reads', async () => {
    const priced = async (client: Client) => (await client.get('/api/collection/ids')).json().albums.map((a: any) => a.discogs_id).sort();
    assert.deepEqual(await priced(viewer), [1, 3]);
    assert.deepEqual(await priced(admin), [1, 2, 3, 4]);
  });

  it('do not have an estimate that leaves them out kept as what the collection is worth', async () => {
    const snapshot = (client: Client) => client.postJson('/api/estimate/snapshot', { value: 10, minValue: 5, maxValue: 15, itemCount: 2 });
    assert.deepEqual((await snapshot(editor)).json(), { success: true, saved: false });
    assert.equal((await exportInstance(admin)).priceHistory.length, 0);
    assert.deepEqual((await snapshot(admin)).json(), { success: true });
    // Hidden from everyone: every estimate covers the same items again.
    await admin.postForm('/admin/visibility/save', { hiddenGenres: 'Secret', applyToAdmin: 'on' });
    assert.deepEqual((await snapshot(editor)).json(), { success: true });
    await admin.postForm('/admin/visibility/save', { hiddenGenres: 'Secret' });
    assert.equal((await exportInstance(admin)).priceHistory.length, 2);
  });

  it('are not what an add is merged into, nor named by the add form or the order of lists', async () => {
    await addMusic(editor, { title: 'Hidden Album', artist: 'Hidden Artist', genres: 'Rock', barcode: '999' });
    const copies = (await exportInstance(admin)).albums.filter(item => item.title === 'Hidden Album');
    const hidden = copies.find(item => String(item._id) === ids['Hidden Album']);
    assert.equal(copies.length, 2, 'a new entry');
    assert.equal(hidden.quantity, 1);
    assert.ok(!hidden.barcode);
    // A visible one is still merged into.
    await addMusic(editor, { title: 'Shown One', artist: 'Someone', genres: 'Rock', discogs_id: '1' });
    const shown = (await exportInstance(admin)).albums.filter(item => item.title === 'Shown One');
    assert.deepEqual(shown.map(item => item.quantity), [2]);

    assert.match((await admin.get('/add-music/manual')).text, /Secret/);
    assert.doesNotMatch((await editor.get('/add-music/manual')).text, /Secret/);

    // Two lines for the admin and one for a member, against a list of one everyone sees.
    const longer = (await admin.postJson('/lists', { name: 'Z mostly hidden' })).json().list.id;
    await admin.postJson(`/api/lists/${longer}/add`, { items: [ids['Shown One'], ids['Hidden Later']] });
    const short = (await admin.postJson('/lists', { name: 'A short' })).json().list.id;
    await admin.postJson(`/api/lists/${short}/add`, { items: [ids['Shown One']] });
    const firstOf = async (client: Client) => {
      const page = (await client.get('/lists?sort=count')).text;
      return page.indexOf('A short') < page.indexOf('Z mostly hidden') ? 'A short' : 'Z mostly hidden';
    };
    assert.deepEqual([await firstOf(admin), await firstOf(viewer)], ['Z mostly hidden', 'A short']);
  });

  it('stay fully in the hands of the admin, and of an editor once shown again', async () => {
    const id = ids['Hidden Album']!;
    assert.equal((await admin.get(`/album/edit/${id}`)).status, 200);
    assert.equal((await admin.postJson(`/api/album/${id}/track/${hiddenTrack}/meta`, { rating: 5 })).status, 200);
    await admin.postForm('/admin/visibility/save', {});
    assert.equal((await editor.get(`/album/edit/${id}`)).status, 200);
    assert.equal((await editor.postJson(`/api/album/${id}/track/${hiddenTrack}/meta`, { rating: 4 })).status, 200);
    assert.match((await viewer.get(`/lists/${everything}`)).text, /Hidden Album/);
  });
});
