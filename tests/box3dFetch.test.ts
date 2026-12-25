import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchBox3d, Box3dClient } from '../plugins/games/box3dFetch';
import { managedItemImagesFrom, rememberImageFields } from '../core/itemImageStorage';

// The registry remembers the fields a plugin marks as images when it registers it
// (core/registry.ts); here the games plugin is not registered, so its are named the same way.
rememberImageFields(gamesPlugin.kind, Object.entries(gamesPlugin.storedFields || {}).filter(([, field]) => field.image).map(([name]) => name));

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

const SIZES: Record<string, [number, number]> = {
  'box-texture': [1061, 680], 'box-2D': [200, 281], 'box-2D-side': [28, 200], 'box-3D': [325, 600]
};

/** A fake ScreenScraper holding one game (id 42, system 1) with the given media types and regions. */
function fakeClient(options: {
  medias?: { type: string; region: string }[];
  results?: { id: number; title: string; year?: number }[];
  sizes?: Record<string, [number, number]>;
  failOn?: string;
  consoleBoxes?: string[];
} = {}) {
  const asked: string[] = [];
  const widths: number[] = [];
  const stored: string[] = [];
  const sizes = { ...SIZES, ...(options.sizes || {}) };
  const client: Box3dClient = {
    systemId: async platform => (/mega ?drive/i.test(platform) ? '1' : ''),
    system: async id => ({ id, nameEu: 'Megadrive', nameUs: 'Genesis', names: [[], [], [], []], consoleBoxes: options.consoleBoxes || [] }),
    search: async () => (options.results ?? [{ id: 42, title: 'Streets of Rage', year: 1991 }]).map(r => ({ ...r, systemId: '1', thumb: '' })),
    game: async id => ({ id, systeme: { id: '1' }, medias: options.medias ?? [] }),
    media: async (_s, _g, media, width) => {
      asked.push(media);
      widths.push(width);
      if (options.failOn && media.startsWith(options.failOn)) {
        const error: any = new Error('ScreenScraper daily quota exceeded');
        error.status = 430;
        throw error;
      }
      const type = media.replace(/\(.*\)$/, '');
      const size = sizes[type];
      return size ? { buffer: png(size[0], size[1]) } : null;
    },
    systemMedia: async (_s, media) => { asked.push(`system:${media}`); return { buffer: png(400, 400) }; },
    store: async () => {
      const path = `/uploads/items/item-00000000-0000-0000-0000-00000000000${stored.length}.png`;
      stored.push(path);
      return path;
    }
  };
  return { client, asked, stored, widths };
}

const every = (type: string) => ['us', 'eu', 'jp'].map(region => ({ type, region }));
const SOR = { title: 'Streets of Rage', platform: 'Sega Mega Drive/Genesis', year: '1991', item_kind: 'game' };

test('a print that folds is stored with its geometry, in the reader\'s region', async () => {
  const { client, asked, stored, widths } = fakeClient({ medias: [...every('box-texture'), ...every('box-2D'), ...every('box-2D-side'), ...every('box-3D')] });
  const result = await fetchBox3d(SOR, 'fr', client);
  assert.deepEqual(result, {
    box3d_source: 'texture',
    box3d_texture: stored[0],
    box3d_thumb: stored[1],
    box3d_geometry: 'width=1061,height=680,front=484,spine=95',
    box3d_region: 'eu',
    screenscraper_id: 42
  });
  // The same print again, small, for the grids and the furniture.
  assert.deepEqual(asked, ['box-texture(eu)', 'box-2D(eu)', 'box-2D-side(eu)', 'box-texture(eu)']);
  assert.equal(widths[3], 480);
  assert.equal(stored.length, 2);
});

test('a region listed but without its picture gives way to the next one', async () => {
  const { client, asked } = fakeClient({ medias: [...every('box-texture'), ...every('box-2D'), ...every('box-2D-side'), { type: 'box-texture', region: 'fr' }] });
  const media = client.media;
  client.media = async (s, g, name, w) => (name.endsWith('(fr)') ? (asked.push(name), null) : media(s, g, name, w));
  const result = await fetchBox3d(SOR, 'fr', client);
  assert.equal(result.box3d_source, 'texture');
  assert.equal(result.box3d_region, 'eu');
  assert.deepEqual(asked.slice(0, 2), ['box-texture(fr)', 'box-texture(eu)']);
});

test('english readers get the american print', async () => {
  const { client, asked } = fakeClient({ medias: [...every('box-texture'), ...every('box-2D'), ...every('box-2D-side')] });
  assert.equal((await fetchBox3d(SOR, 'en', client)).box3d_region, 'us');
  assert.equal(asked[0], 'box-texture(us)');
});

test('a print that does not fold falls back to the ready-made render', async () => {
  const { client, stored } = fakeClient({
    medias: [...every('box-texture'), ...every('box-2D'), ...every('box-2D-side'), ...every('box-3D')],
    sizes: { 'box-texture': [1622, 680], 'box-2D': [680, 680], 'box-2D-side': [65, 680] }
  });
  const result = await fetchBox3d(SOR, 'fr', client);
  assert.equal(result.box3d_source, 'render');
  assert.equal(result.box3d_texture, stored[0]);
  assert.equal(result.box3d_geometry, '');
  assert.equal(stored.length, 1, 'the print that did not fold is not kept');
});

test('no match: generated, nothing stored', async () => {
  const { client, stored } = fakeClient({ results: [{ id: 9, title: 'Columns', year: 1990 }] });
  assert.deepEqual(await fetchBox3d(SOR, 'fr', client), { box3d_source: 'generated', box3d_texture: '', box3d_thumb: '', box3d_geometry: '', box3d_region: '' });
  assert.equal(stored.length, 0);
});

test('a platform ScreenScraper does not know: generated without a search', async () => {
  const { client } = fakeClient();
  assert.equal((await fetchBox3d({ ...SOR, platform: 'other' }, 'fr', client)).box3d_source, 'generated');
});

test('a console gets its system\'s box, without a game search', async () => {
  const { client, asked } = fakeClient({ consoleBoxes: ['BoitierConsole3D(us)', 'BoitierConsole3D(eu)'] });
  const result = await fetchBox3d({ title: 'Sega Mega Drive', item_kind: 'console' }, 'fr', client);
  assert.equal(result.box3d_source, 'render');
  assert.equal(result.box3d_region, 'eu');
  assert.deepEqual(asked, ['system:BoitierConsole3D(eu)']);
});

test('a refusal from ScreenScraper is thrown to the caller, nothing stored', async () => {
  const { client, stored } = fakeClient({ medias: [...every('box-texture'), ...every('box-2D'), ...every('box-2D-side')], failOn: 'box-2D' });
  await assert.rejects(fetchBox3d(SOR, 'fr', client), (err: any) => err.status === 430);
  assert.equal(stored.length, 0);
});

test('the small copy of the print counts among an item\'s managed images too', () => {
  const thumb = '/uploads/items/item-11111111-1111-4111-8111-111111111111.jpg';
  assert.deepEqual(managedItemImagesFrom({ box3d_thumb: thumb }), [thumb]);
});

test('the 3D print counts among an item\'s managed images', () => {
  const cover = '/uploads/items/item-11111111-1111-1111-1111-111111111111.jpg';
  const print = '/uploads/items/item-22222222-2222-2222-2222-222222222222.jpg';
  assert.deepEqual(managedItemImagesFrom({ cover_image: cover, box3d_texture: print }).sort(), [cover, print].sort());
});

test('the image sweep keeps a 3D print an item still shows', async () => {
  const { db } = await import('../core/db');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { deleteUnusedManagedItemImages, ITEM_IMAGES_DIR } = await import('../core/itemImageStorage');
  const print = '/uploads/items/item-33333333-3333-3333-3333-333333333333.jpg';
  const file = path.join(ITEM_IMAGES_DIR, path.basename(print));
  const original = { items: db.items.find, collections: db.collections.find, settings: db.settings.find };
  // Answers like the store would: the item comes back only to a query that asks about the print's field.
  (db.items as any).find = async (filter: any, options: any) =>
    (JSON.stringify(filter).includes('box3d_texture') && options?.fields?.includes('box3d_texture') ? [{ box3d_texture: print }] : []);
  (db.collections as any).find = async () => [];
  (db.settings as any).find = async () => [];
  await fs.mkdir(ITEM_IMAGES_DIR, { recursive: true });
  await fs.writeFile(file, 'x');
  try {
    assert.equal(await deleteUnusedManagedItemImages([print]), 0);
    await fs.access(file);
  } finally {
    (db.items as any).find = original.items;
    (db.collections as any).find = original.collections;
    (db.settings as any).find = original.settings;
    await fs.rm(file, { force: true });
  }
});

import { box3dSweepOnce, isBox3dCandidate, Box3dSweepDeps } from '../plugins/games/box3dFetch';

function sweepDeps(items: any[], fetch: (item: any) => Promise<Record<string, any>>, disabled: any[] = []) {
  const saved: { title: string; fields: Record<string, any> }[] = [];
  const fetched: string[] = [];
  const asked: { limit: number; exclude: any[] }[] = [];
  const deps: Box3dSweepDeps = {
    disabledCollections: async () => disabled,
    pending: async (limit, exclude) => { asked.push({ limit, exclude }); return items.filter(i => !exclude.includes(i.collection)).slice(0, limit); },
    languageOf: async () => 'fr',
    fetch: async item => { fetched.push(item.title); return fetch(item); },
    save: async (item, fields) => { saved.push({ title: item.title, fields }); }
  };
  return { deps, saved, fetched, asked };
}

const game = (title: string, extra: Record<string, any> = {}) => ({ title, platform: 'Sega Mega Drive', format: 'physical', item_kind: 'game', collection: 'c1', ...extra });

test('the sweep takes at most five physical games or consoles never looked up', async () => {
  const items = Array.from({ length: 8 }, (_, i) => game(`G${i}`));
  const { deps, saved, fetched } = sweepDeps(items, async () => ({ box3d_source: 'texture' }));
  assert.deepEqual(await box3dSweepOnce(deps), { done: 5, stoppedOnQuota: false, unavailable: false });
  assert.deepEqual(fetched, ['G0', 'G1', 'G2', 'G3', 'G4']);
  assert.equal(saved.length, 5);
});

test('digital games, accessories, games without a platform and ones already looked up are never fetched', async () => {
  const items = [
    game('Digital', { format: 'digital' }),
    game('Pad', { item_kind: 'accessory' }),
    game('Wished', { platform: '' }),
    game('Done', { box3d_source: 'generated' }),
    game('Console', { item_kind: 'console', platform: '' }),
    game('Old game', { item_kind: undefined })
  ];
  const { deps, fetched } = sweepDeps(items, async () => ({ box3d_source: 'render' }));
  await box3dSweepOnce(deps);
  assert.deepEqual(fetched, ['Console', 'Old game']);
  assert.equal(isBox3dCandidate(game('X', { box3d_source: '' })), true);
});

test('a spent quota stops the pass and leaves the rest untouched', async () => {
  let calls = 0;
  const { deps, saved } = sweepDeps([game('A'), game('B'), game('C')], async () => {
    calls += 1;
    if (calls === 2) { const e: any = new Error('quota'); e.status = 430; throw e; }
    return { box3d_source: 'texture' };
  });
  assert.deepEqual(await box3dSweepOnce(deps), { done: 1, stoppedOnQuota: true, unavailable: false });
  assert.deepEqual(saved.map(s => s.title), ['A']);
});

test('when every lookup of a pass fails, ScreenScraper is out: nothing is written', async () => {
  const { deps, saved, fetched } = sweepDeps([game('A'), game('B'), game('C')], async () => {
    const e: any = new Error('closed to non-members'); e.status = 401; throw e;
  });
  assert.deepEqual(await box3dSweepOnce(deps), { done: 0, stoppedOnQuota: false, unavailable: true });
  assert.deepEqual(saved, []);
  assert.deepEqual(fetched, ['A', 'B', 'C']);
});

test('a game that keeps failing while others succeed gets the generated box on its third pass', async () => {
  const failures = new Map<string, number>();
  const items = [game('Broken', { _id: 'b' }), game('Fine', { _id: 'f' })];
  const run = async () => {
    const { deps, saved } = sweepDeps(items, async item => {
      if (item.title === 'Broken') throw new Error('unreadable answer');
      return { box3d_source: 'texture' };
    });
    deps.failures = failures;
    await box3dSweepOnce(deps);
    return saved;
  };
  assert.deepEqual((await run()).map(s => s.title), ['Fine']);
  assert.deepEqual((await run()).map(s => s.title), ['Fine']);
  assert.deepEqual(await run(), [{ title: 'Fine', fields: { box3d_source: 'texture' } }, { title: 'Broken', fields: { box3d_source: 'generated' } }]);
  assert.equal(failures.has('b'), false);
});

test('a system list that could not be loaded is an outage, not an unknown platform', async () => {
  const { systemIdForPlatform } = await import('../plugins/games/screenscraper');
  const saved = { fetch: globalThis.fetch, id: process.env.SCREENSCRAPER_DEV_ID, pw: process.env.SCREENSCRAPER_DEV_PASSWORD };
  process.env.SCREENSCRAPER_DEV_ID = 'dev';
  process.env.SCREENSCRAPER_DEV_PASSWORD = 'pw';
  globalThis.fetch = (async () => new Response('API closed', { status: 503 })) as any;
  try {
    await assert.rejects(systemIdForPlatform('Sega Mega Drive'), (err: any) => err.status === 503);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.id === undefined) delete process.env.SCREENSCRAPER_DEV_ID; else process.env.SCREENSCRAPER_DEV_ID = saved.id;
    if (saved.pw === undefined) delete process.env.SCREENSCRAPER_DEV_PASSWORD; else process.env.SCREENSCRAPER_DEV_PASSWORD = saved.pw;
  }
});

test('collections that turned the 3D boxes off are left out of the query', async () => {
  const { deps, fetched, asked } = sweepDeps([game('Off', { collection: 'c2' }), game('On')], async () => ({ box3d_source: 'texture' }), ['c2']);
  await box3dSweepOnce(deps);
  assert.deepEqual(fetched, ['On']);
  assert.deepEqual(asked[0]!.exclude, ['c2']);
});

import { box3dChooseRoute, box3dCandidatesRoute, Box3dRouteDeps } from '../plugins/games/box3dRoutes';
import gamesPlugin from '../plugins/games/index';

function routeDeps(item: any) {
  const saved: Record<string, any>[] = [];
  const cleaned: string[][] = [];
  const deps: Box3dRouteDeps = {
    findItem: async (id, collectionId) => (item && id === String(item._id) && collectionId === item.collection ? item : null),
    candidates: async () => [{ id: 42, title: 'Streets of Rage', year: 1991, systemId: '1', thumb: '/api/games/screenscraper/media?x' }],
    fetchFor: async (_item, game) => ({ box3d_source: 'texture', box3d_texture: `/uploads/items/item-new-${game}.jpg`, box3d_geometry: 'width=1061,height=680,front=484,spine=96', box3d_region: 'eu', screenscraper_id: game }),
    save: async (_item, fields) => { saved.push(fields); },
    cleanup: async images => { cleaned.push(images); }
  };
  return { deps, saved, cleaned };
}

function call(handler: any, params: { id: string; body?: any; collection?: string }) {
  let status = 200;
  let body: any;
  const res: any = {
    locals: { activeCollectionId: params.collection ?? 'c1' },
    status(code: number) { status = code; return res; },
    json(value: any) { body = value; return res; }
  };
  const req: any = { params: { id: params.id }, body: params.body || {}, language: 'fr', res };
  return Promise.resolve(handler(req, res)).then(() => ({ status, body }));
}

const OWNED = { _id: 'g1', collection: 'c1', title: 'Streets of Rage', platform: 'Sega Mega Drive', box3d_source: 'texture', box3d_texture: '/uploads/items/item-old.jpg', box3d_thumb: '/uploads/items/item-old-small.jpg' };

test('choosing "no 3D box" writes none and lets the old print go', async () => {
  const { deps, saved, cleaned } = routeDeps(OWNED);
  assert.deepEqual(await call(box3dChooseRoute(deps), { id: 'g1', body: { none: true } }), { status: 200, body: { success: true } });
  assert.deepEqual(saved, [{ box3d_source: 'none', box3d_texture: '', box3d_thumb: '', box3d_geometry: '', box3d_region: '' }]);
  assert.deepEqual(cleaned, [['/uploads/items/item-old.jpg', '/uploads/items/item-old-small.jpg']]);
});

test('choosing another game writes what was fetched for it', async () => {
  const { deps, saved, cleaned } = routeDeps(OWNED);
  await call(box3dChooseRoute(deps), { id: 'g1', body: { game: 42 } });
  assert.equal(saved[0]!.screenscraper_id, 42);
  assert.equal(saved[0]!.box3d_texture, '/uploads/items/item-new-42.jpg');
  assert.deepEqual(cleaned, [['/uploads/items/item-old.jpg', '/uploads/items/item-old-small.jpg']]);
});

test('"try again" hands the game back to the background lookup', async () => {
  const { deps, saved } = routeDeps(OWNED);
  await call(box3dChooseRoute(deps), { id: 'g1', body: { retry: true } });
  assert.equal(saved[0]!.box3d_source, '');
});

test('a game of another collection, or a malformed choice, changes nothing', async () => {
  const { deps, saved } = routeDeps(OWNED);
  assert.equal((await call(box3dChooseRoute(deps), { id: 'g1', body: { none: true }, collection: 'c2' })).status, 404);
  assert.equal((await call(box3dCandidatesRoute(deps), { id: 'g1', collection: 'c2' })).status, 404);
  assert.equal((await call(box3dChooseRoute(deps), { id: 'g1', body: { game: 'x' } })).status, 400);
  assert.equal(saved.length, 0);
});

test('the 3D box routes are for editors only', () => {
  const routes = (gamesPlugin.apiRoutes || []).filter(r => r.path.startsWith('/api/games/box3d/'));
  assert.equal(routes.length, 2);
  assert.ok(routes.every(r => r.requireEditor === true));
});

test('an error page sent as a picture is no picture', async () => {
  const { fetchScreenScraperSystemMedia } = await import('../plugins/games/screenscraper');
  const saved = { fetch: globalThis.fetch, id: process.env.SCREENSCRAPER_DEV_ID, pw: process.env.SCREENSCRAPER_DEV_PASSWORD };
  process.env.SCREENSCRAPER_DEV_ID = 'dev';
  process.env.SCREENSCRAPER_DEV_PASSWORD = 'pw';
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    return new Response('<br />\n<b>Warning</b>: imagecreatefromjpeg()', { status: 200, headers: { 'content-type': 'image/png' } });
  }) as any;
  try {
    assert.equal(await fetchScreenScraperSystemMedia('1', 'BoitierConsole3D(fr)', 600), null);
    // A system's pictures are PNG at the source; asking for JPEG is what breaks them.
    assert.match(asked[0]!, /outputformat=png/);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.id === undefined) delete process.env.SCREENSCRAPER_DEV_ID; else process.env.SCREENSCRAPER_DEV_ID = saved.id;
    if (saved.pw === undefined) delete process.env.SCREENSCRAPER_DEV_PASSWORD; else process.env.SCREENSCRAPER_DEV_PASSWORD = saved.pw;
  }
});

test('a backup carries the 3D print to its new name on restore', async () => {
  const { writeBackupArchive, readBackupArchive } = await import('../core/backupArchive');
  const { storeItemImage, managedItemImageFile } = await import('../core/itemImageStorage');
  const fsp = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { PassThrough } = await import('node:stream');
  const print = await storeItemImage(png(4, 4));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'box3d-backup-'));
  const zip = path.join(dir, 'backup.zip');
  const imported: string[] = [];
  try {
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on('data', c => chunks.push(c));
    await writeBackupArchive(out, { albums: [{ _id: 'a1', title: 'Streets of Rage', box3d_source: 'texture', box3d_texture: print }] } as any);
    out.end();
    await fsp.writeFile(zip, Buffer.concat(chunks));
    const { data, importedImages } = await readBackupArchive(zip);
    imported.push(...importedImages);
    assert.equal(importedImages.length, 1);
    assert.equal(data.albums[0].box3d_texture, importedImages[0]);
  } finally {
    for (const image of [print, ...imported]) await fsp.rm(managedItemImageFile(image)!, { force: true });
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('the sweep asks the store only for items it can look up, so platformless games never block the queue', async () => {
  const { box3dPendingFilter } = await import('../plugins/games/box3dFetch');
  const { matches } = await import('../core/db/match');
  const filter = box3dPendingFilter(['c2']);
  const take = (doc: Record<string, any>) => matches({ kind: 'Game', collection: 'c1', ...doc }, filter);
  assert.equal(take({ title: 'Wished', platform: '' }), false);
  assert.equal(take({ title: 'Wished' }), false);
  assert.equal(take({ title: '', item_kind: 'console' }), false);
  assert.equal(take({ title: 'Streets of Rage', platform: 'Sega Mega Drive' }), true);
  assert.equal(take({ title: 'Sega Mega Drive', item_kind: 'console' }), true);
  assert.equal(take({ title: 'Streets of Rage', platform: 'Sega Mega Drive', collection: 'c2' }), false);
  assert.equal(take({ title: 'Streets of Rage', platform: 'Sega Mega Drive', format: 'digital' }), false);
  assert.equal(take({ title: 'Pad', platform: 'Sega Mega Drive', item_kind: 'accessory' }), false);
  assert.equal(take({ title: 'Done', platform: 'Sega Mega Drive', box3d_source: 'generated' }), false);
});

test('the background lookup runs only on a member account, and leaves part of its daily quota to the user', async () => {
  const { box3dSweepMayRun } = await import('../plugins/games/box3dFetch');
  const ready = { configured: true, member: true, spent: false, used: 0, max: 0 };
  assert.equal(box3dSweepMayRun(ready), true);
  // The bundled developer pair alone: every instance would scrape under one name.
  assert.equal(box3dSweepMayRun({ ...ready, member: false }), false);
  assert.equal(box3dSweepMayRun({ ...ready, configured: false }), false);
  assert.equal(box3dSweepMayRun({ ...ready, spent: true }), false);
  // 30 % of the day stays for searches and imports.
  assert.equal(box3dSweepMayRun({ ...ready, used: 13999, max: 20000 }), true);
  assert.equal(box3dSweepMayRun({ ...ready, used: 14000, max: 20000 }), false);
});
