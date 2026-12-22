import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { exportInstance, login, saveItem, setupAdmin } from './fixtures';

const backend = backendFor('plugin_sharing');

describe('custom plugins shared between collections', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  // Admin of the second collection only
  let mallory: Client;
  let first: string;
  let second: string;

  const plugin = async (id: string) => (await exportInstance(admin)).customPlugins.find((p: any) => p.id === id);
  const moduleOf = async (collectionId: string, id: string) =>
    (await exportInstance(admin)).settings.find((s: any) => String(s.collection) === collectionId).modules[id];
  const create = (client: Client, label: string) => client.postJson('/create-plugin/save', { label, creatorLabel: 'Maker' });
  const rename = (client: Client, id: string, label: string) =>
    client.postJson('/create-plugin/save', { editId: id, id, label, creatorLabel: 'Maker' });
  const remove = (client: Client, id: string) => client.postJson(`/create-plugin/delete/${id}`, {});
  const activate = (collectionId: string) => admin.postForm('/collection/switch', { collectionId });
  const editable = async (client: Client, id: string) => (await client.get('/create-plugin')).text.includes(`/create-plugin?edit=${id}"`);

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    await admin.postForm('/admin/collections/create', { name: 'Second' });
    const { collections } = await exportInstance(admin);
    second = String(collections.find((c: any) => c.name === 'Second')._id);
    first = String(collections.find((c: any) => c.name !== 'Second')._id);
    await activate(second);
    const page = await admin.postForm('/admin/members/create', { username: 'mallory', email: 'mallory@example.test', role: 'admin' });
    const password = page.text.match(/<code class="text-xl[^"]*">([^<]+)<\/code>/)![1]!
      .replace(/&(amp|lt|gt|#34|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', '#34': '"', '#39': "'" } as Record<string, string>)[e]!);
    // A token is dated to the second and refused when older than the account.
    await new Promise(resolve => setTimeout(resolve, 1100));
    mallory = await login(app, 'mallory', password);
    await activate(first);
    assert.equal((await create(admin, 'Comics')).status, 200);
  });
  after(async () => { await app?.stop(); });

  it('leaves one another collection uses to the instance admin', async () => {
    const before = await plugin('comics');
    for (const reply of [await rename(mallory, 'comics', 'Taken'), await remove(mallory, 'comics')]) {
      assert.equal(reply.status, 403);
      assert.match(reply.text, /only the instance admin/);
    }
    assert.equal((await mallory.postJson('/create-plugin/save', { editId: 'comics', id: 'stolen', label: 'Stolen', creatorLabel: 'Maker' })).status, 403);
    assert.deepEqual((await plugin('comics')).config, before.config);
    assert.equal(await editable(mallory, 'comics'), false);
    assert.match((await mallory.get('/create-plugin')).text, /only the instance admin/);
    assert.match((await mallory.get('/create-plugin?edit=comics')).text, /const editConfig = null/);

    assert.equal(await editable(admin, 'comics'), true);
    assert.equal((await rename(admin, 'comics', 'Comic books')).status, 200);
  });

  it('counts for a collection admin the items of their collection only, and keeps the type closed while others hold some', async () => {
    assert.equal((await saveItem(admin, 'comics', { title: 'Watchmen', creator: 'Alan Moore' })).status, 302);
    assert.match((await admin.get('/create-plugin')).text, /\/comics · 1 /);
    assert.match((await mallory.get('/create-plugin')).text, /\/comics · 0 /);
    // Turned off there, but its items are still in it.
    await admin.postForm('/admin/modules/save', { musicActive: 'on', mergeDuplicates: 'on' });
    assert.equal((await remove(mallory, 'comics')).status, 403);
  });

  it('lets a collection admin manage one only their collection uses', async () => {
    assert.equal((await create(mallory, 'Stamps')).status, 200);
    assert.equal(await editable(mallory, 'stamps'), true);
    assert.equal((await rename(mallory, 'stamps', 'Old stamps')).status, 200);
    assert.equal((await plugin('stamps')).config.label, 'Old stamps');

    // The first collection turns it on: theirs no more. Off again: theirs.
    await admin.postForm('/admin/modules/save', { musicActive: 'on', stampsActive: 'on', mergeDuplicates: 'on' });
    assert.equal((await remove(mallory, 'stamps')).status, 403);
    await admin.postForm('/admin/modules/save', { musicActive: 'on', mergeDuplicates: 'on' });
    assert.equal((await remove(mallory, 'stamps')).status, 200);
    assert.equal(await plugin('stamps'), undefined);
  });

  it('does not take a type from its collection when the instance admin edits it from another', async () => {
    assert.equal((await create(mallory, 'Coins')).status, 200);
    assert.equal((await rename(admin, 'coins', 'Old coins')).status, 200);
    assert.equal(await moduleOf(first, 'coins'), undefined, 'not turned on where it was edited from');
    assert.equal((await rename(mallory, 'coins', 'Coins')).status, 200);

    // Given another id, it stays on where it was and nowhere else.
    assert.equal((await admin.postJson('/create-plugin/save', { editId: 'coins', id: 'medals', label: 'Medals', creatorLabel: 'Maker' })).status, 200);
    assert.deepEqual([await moduleOf(second, 'medals'), await moduleOf(second, 'coins'), await moduleOf(first, 'medals')], [true, undefined, undefined]);
    assert.equal((await remove(mallory, 'medals')).status, 200);
  });

  it('refuses an id whose items another collection still holds, and forgets a deleted type everywhere', async () => {
    await admin.postForm('/admin/modules/save', { musicActive: 'on', comicsActive: 'on', mergeDuplicates: 'on' });
    assert.equal((await remove(admin, 'comics')).status, 200);
    assert.equal(await moduleOf(first, 'comics'), undefined);

    const reply = await create(mallory, 'Comics');
    assert.equal(reply.status, 400, reply.text);
    assert.equal(await plugin('comics'), undefined);
    // Making it again is how the instance admin brings its items back.
    assert.equal((await create(admin, 'Comics')).status, 200);
    assert.match((await admin.get('/collection?type=comics&limit=200')).text, /Watchmen/);
  });
});
