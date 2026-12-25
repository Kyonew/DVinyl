import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { exportInstance, itemByTitle, saveItem, setupAdmin } from './fixtures';

const backend = backendFor('box3d');

// The games' 3D boxes (#272). Without ScreenScraper in the sandbox, a game is drawn as the
// box built on its own cover, which is enough to see where the boxes go and what the
// setting turns off.
describe('3D boxes of the games', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  let gameId = '';
  const modules = (box3d: boolean) => admin.postForm('/admin/modules/save', {
    gamesActive: 'on', mergeDuplicates: 'on', ...(box3d ? { pluginSetting_games_box3d: 'on' } : {})
  });

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    assert.equal((await modules(true)).status, 302);
    const reply = await saveItem(admin, 'games', {
      title: 'Streets of Rage', developer: 'Sega', platform: 'Sega Mega Drive', format: 'physical',
      images_json: JSON.stringify(['https://example.test/sor.jpg'])
    });
    assert.equal(reply.status, 302);
    gameId = String(itemByTitle(await exportInstance(admin), 'Streets of Rage')._id);
  });
  after(async () => { await app?.stop(); });

  it('shows a still box in the collection grid', async () => {
    const page = (await admin.get('/collection?type=games')).text;
    assert.match(page, /data-box3d="still"/);
    // The phones' service worker keeps /styles/ until the app version changes: the
    // address changes with the file instead.
    assert.match(page, /\/styles\/box3d\.css\?v=[0-9a-f]{10}"/);
  });

  it('shows a box to turn on the detail page, on phones and computers, and keeps the gallery', async () => {
    const page = (await admin.get(`/game/${gameId}`)).text;
    // The boxes themselves, not the script that looks them up.
    assert.equal(page.match(/data-box3d="interactive" style=/g)?.length, 2);
    assert.match(page, /id="galleryStrip"/);
    // One view at a time: a 3D / photos switch on a phone and on a computer.
    assert.equal(page.match(/data-box3d-switch /g)?.length, 2);
    assert.equal(page.match(/data-box3d-view="3d"/g)?.length, 2);
    assert.equal(page.match(/data-box3d-view="photo"/g)?.length, 2);
    assert.doesNotMatch(page, /data-cover-layer-show/);
  });

  it('stands on the furniture on a spine made from its cover', async () => {
    // The view draws nothing before a first piece of furniture exists; the game stands in its reserve.
    assert.equal((await admin.postJson('/shelf/furniture', { name: 'Billy', layout: 'rows' })).status < 300, true);
    const page = (await admin.get('/collection?type=games&view=shelf')).text;
    assert.match(page, /data-art="cover"/);
    // The quotes come HTML-escaped inside the style attribute.
    assert.match(page, /--art: url\(&#39;https:\/\/example\.test\/sor\.jpg&#39;\)/);
    assert.match(page, /class="shelf-art"/);
  });

  it('offers editors to choose another box on the game\'s page', async () => {
    assert.match((await admin.get(`/game/${gameId}`)).text, /data-box3d-choose/);
  });

  it('"no 3D box" goes back to the flat cover, and the choice stays on offer', async () => {
    const reply = await admin.postJson(`/api/games/box3d/${gameId}`, { none: true });
    assert.equal(reply.status, 200);
    const page = (await admin.get(`/game/${gameId}`)).text;
    assert.doesNotMatch(page, /data-box3d="interactive" style=/);
    assert.match(page, /data-box3d-choose/);
    assert.equal((await admin.postJson(`/api/games/box3d/${gameId}`, { retry: true })).status, 200);
    assert.match((await admin.get(`/game/${gameId}`)).text, /data-box3d="interactive" style=/);
  });

  it('an edit form neither carries nor puts back the box the server chose', async () => {
    assert.equal((await admin.postJson(`/api/games/box3d/${gameId}`, { none: true })).status, 200);
    assert.doesNotMatch((await admin.get(`/game/edit/${gameId}`)).text, /name="box3d_|name="screenscraper_id"/);
    // A tab opened before another box was chosen still posts the old one.
    const reply = await saveItem(admin, 'games', {
      mongo_id: gameId, title: 'Streets of Rage', developer: 'Sega', platform: 'Sega Mega Drive', format: 'physical',
      box3d_source: 'texture', box3d_texture: '/uploads/items/item-0b0b0b0b-0000-4000-8000-000000000002.jpg',
      box3d_geometry: 'width=1061,height=680,front=484,spine=96', screenscraper_id: 7
    });
    assert.equal(reply.status, 302);
    const item = itemByTitle(await exportInstance(admin), 'Streets of Rage');
    assert.equal(item.box3d_source, 'none');
    assert.ok(!item.box3d_texture);
    assert.ok(!item.screenscraper_id);
    assert.equal((await admin.postJson(`/api/games/box3d/${gameId}`, { retry: true })).status, 200);
  });

  it('a digital game keeps its flat cover', async () => {
    await saveItem(admin, 'games', {
      title: 'Sonic Mania', developer: 'Sega', platform: 'PC', format: 'digital',
      images_json: JSON.stringify(['https://example.test/mania.jpg'])
    });
    const id = String(itemByTitle(await exportInstance(admin), 'Sonic Mania')._id);
    assert.doesNotMatch((await admin.get(`/game/${id}`)).text, /data-box3d/);
  });

  it('turned off, every page is as it was', async () => {
    assert.equal((await modules(false)).status, 302);
    assert.doesNotMatch((await admin.get('/collection?type=games')).text, /data-box3d/);
    assert.doesNotMatch((await admin.get('/collection?type=games&view=shelf')).text, /class="shelf-art"/);
    const page = (await admin.get(`/game/${gameId}`)).text;
    assert.doesNotMatch(page, /data-box3d/);
    assert.match(page, /id="mainImage"/);
  });
});
