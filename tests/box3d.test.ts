import { cssUrl } from '../core/assetUrl';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  foldGeometry, formatGeometry, parseGeometry, imageDimensions, box3dView, pickMatch
} from '../plugins/games/box3d';

test('folds a Mega Drive print (Streets of Rage)', () => {
  assert.deepEqual(foldGeometry({ w: 1061, h: 680 }, { w: 484, h: 680 }, { w: 96, h: 680 }), { width: 1061, height: 680, front: 484, spine: 96 });
});

test('scales the front and the spine to the height of the print', () => {
  // The two small pictures are asked for at a reduced width.
  assert.deepEqual(foldGeometry({ w: 1061, h: 680 }, { w: 200, h: 281 }, { w: 28, h: 200 }), { width: 1061, height: 680, front: 484, spine: 95 });
});

test('refuses a jewel-case print whose back is not the front\'s width (Crash Bandicoot PS1)', () => {
  assert.equal(foldGeometry({ w: 1622, h: 680 }, { w: 680, h: 680 }, { w: 65, h: 680 }), null);
});

test('refuses a print narrower than its front and spine', () => {
  assert.equal(foldGeometry({ w: 500, h: 680 }, { w: 484, h: 680 }, { w: 96, h: 680 }), null);
});

test('geometry text round-trips and rejects junk', () => {
  assert.equal(formatGeometry({ width: 1061, height: 680, front: 484, spine: 96 }), 'width=1061,height=680,front=484,spine=96');
  assert.deepEqual(parseGeometry('width=1061,height=680,front=484,spine=96'), { width: 1061, height: 680, front: 484, spine: 96 });
  assert.equal(parseGeometry('width=1061,height=680,front=0,spine=96'), null);
  assert.equal(parseGeometry('width=500,height=680,front=484,spine=96'), null);
  assert.equal(parseGeometry('width=1061,height=680,front=484'), null);
  assert.equal(parseGeometry(undefined), null);
  assert.equal(parseGeometry(''), null);
});

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function jpeg(w: number, h: number): Buffer {
  // SOI, an APP0 segment to skip, then SOF0 with height before width.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x01, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

test('reads PNG and JPEG dimensions', () => {
  assert.deepEqual(imageDimensions(png(1061, 680)), { w: 1061, h: 680 });
  assert.deepEqual(imageDimensions(jpeg(96, 680)), { w: 96, h: 680 });
  assert.equal(imageDimensions(Buffer.from('NOMEDIA')), null);
  assert.equal(imageDimensions(Buffer.alloc(0)), null);
});

test('view model', () => {
  const tex = { box3d_source: 'texture', box3d_texture: '/uploads/items/item-x.jpg', box3d_geometry: 'width=1061,height=680,front=484,spine=96', cover_image: 'c', title: 'T' };
  assert.equal(box3dView(tex, false).mode, 'flat');
  assert.deepEqual(box3dView(tex, true), { mode: 'texture', url: '/uploads/items/item-x.jpg', geometry: { width: 1061, height: 680, front: 484, spine: 96 } });
  assert.deepEqual(box3dView({ ...tex, box3d_thumb: '/uploads/items/item-s.jpg' }, true), { mode: 'texture', url: '/uploads/items/item-x.jpg', small: '/uploads/items/item-s.jpg', geometry: { width: 1061, height: 680, front: 484, spine: 96 } });
  assert.equal(box3dView({ ...tex, box3d_geometry: '' }, true).mode, 'generated');
  assert.deepEqual(box3dView({ box3d_source: 'render', box3d_texture: '/uploads/items/item-y.jpg' }, true), { mode: 'render', url: '/uploads/items/item-y.jpg' });
  assert.equal(box3dView({ box3d_source: 'render', cover_image: 'c', title: 'T' }, true).mode, 'generated');
  assert.equal(box3dView({ box3d_source: 'none', cover_image: 'c' }, true).mode, 'flat');
  assert.deepEqual(box3dView({ box3d_source: '', cover_image: 'c', title: 'T' }, true), { mode: 'generated', url: 'c', title: 'T' });
  assert.equal(box3dView({ format: 'digital', cover_image: 'c' }, true).mode, 'flat');
  assert.equal(box3dView({ item_kind: 'accessory', cover_image: 'c' }, true).mode, 'flat');
  assert.equal(box3dView({ cover_image: '/ressources/logo.png' }, true).mode, 'flat');
  assert.equal(box3dView({ cover_image: '' }, true).mode, 'flat');
  assert.equal(box3dView(null, true).mode, 'flat');
});

test('a console without its own box is its picture, never a game case', () => {
  const console_ = { item_kind: 'console', title: 'PlayStation 5', cover_image: 'ps5.jpg' };
  assert.deepEqual(box3dView({ ...console_, box3d_source: 'generated' }, true), { mode: 'flat' });
  assert.deepEqual(box3dView({ ...console_, box3d_source: '' }, true), { mode: 'flat' });
  assert.deepEqual(box3dView({ ...console_, box3d_source: 'render', box3d_texture: 'box.png' }, true), { mode: 'render', url: 'box.png' });
});

test('match: exact normalised title, else same year ±1, else none', () => {
  const r = [{ id: 1, title: 'Sonic the Hedgehog 3', year: 2024 }, { id: 2, title: 'Sonic The Hedgehog 3', year: 1994 }];
  assert.equal(pickMatch(r, 'Sonic the Hedgehog 3', 1994), 2);
  assert.equal(pickMatch(r, 'Sonic the Hedgehog 3', 2024), 1);
  assert.equal(pickMatch([{ id: 7, title: 'Streets of Rage (Bare Knuckle)', year: 1991 }], 'Streets of Rage', 1992), 7);
  assert.equal(pickMatch([{ id: 7, title: 'Streets of Rage (Bare Knuckle)', year: 1991 }], 'Streets of Rage', 1995), null);
  assert.equal(pickMatch([{ id: 7, title: 'Columns', year: 1990 }], 'Streets of Rage', 1991), null);
  assert.equal(pickMatch([], 'Streets of Rage', 1991), null);
  // ScreenScraper's French typography is the same title.
  const gta = [{ id: 21890, title: 'Grand Theft Auto : Vice City', year: 2002 }, { id: 21915, title: 'Grand Theft Auto : Vice City Stories', year: 2007 }];
  assert.equal(pickMatch(gta, 'Grand Theft Auto: Vice City', 2002), 21890);
  // The 2024 promotional cartridge is not the 1994 game of the same name; a European
  // release a year or two after the first one still is the same game.
  assert.equal(pickMatch([{ id: 2, title: 'Sonic The Hedgehog 3', year: 1994 }], 'Sonic the Hedgehog 3', 2024), null);
  assert.equal(pickMatch([{ id: 2, title: 'Sonic The Hedgehog 3', year: 1994 }], 'Sonic the Hedgehog 3', 1996), 2);
  assert.equal(pickMatch([{ id: 2, title: 'Sonic The Hedgehog 3' }], 'Sonic the Hedgehog 3', 2024), 2);
});

import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ejs = require('ejs');

const COVER_VIEW = path.join(__dirname, '../views/partials/item-cover.ejs');
const coverLocals = (plugin: any) => ({
  item: { _id: 'i1', title: 'Streets of Rage', cover_image: '/uploads/items/item-c.jpg' },
  plugin,
  gridAspect: 'aspect-[2/3]',
  settings: { pluginSettings: {} },
  showBadge: false,
  itemImageUrl: (v: string) => v,
  cssUrl,
  t: (k: string) => k
});

test('a grid tile is today\'s cover when the plugin draws nothing of its own', async () => {
  const html = await ejs.renderFile(COVER_VIEW, coverLocals({ aspectRatioClass: 'aspect-[2/3]' }));
  assert.match(html, /<img src="\/uploads\/items\/item-c\.jpg"/);
  assert.doesNotMatch(html, /data-box3d/);
});

test('a grid tile shows the plugin\'s own cover when it has one for the item', async () => {
  const plugin = {
    aspectRatioClass: 'aspect-[2/3]',
    partialsPath: 'plugins/games/partials',
    gridCoverPartial: 'box3d-grid.ejs',
    customCover: () => ({ mode: 'texture', url: '/uploads/items/item-t.jpg', geometry: { width: 1061, height: 680, front: 484, spine: 96 } })
  };
  const html = await ejs.renderFile(COVER_VIEW, coverLocals(plugin));
  assert.match(html, /data-box3d="still"/);
  assert.match(html, /item-t\.jpg/);
  assert.doesNotMatch(html, /class="relative z-10 w-full h-full/);
});

test('a plugin that has nothing of its own for one item leaves that tile as it is', async () => {
  const plugin = { aspectRatioClass: 'aspect-[2/3]', partialsPath: 'plugins/games/partials', gridCoverPartial: 'box3d-grid.ejs', customCover: () => null };
  const html = await ejs.renderFile(COVER_VIEW, coverLocals(plugin));
  assert.doesNotMatch(html, /data-box3d/);
});

test('a grid tile and a spine take the small copy of the print, the detail page the full one', async () => {
  const { gamesPlugin } = await import('../plugins/games/index');
  const plugin = {
    aspectRatioClass: 'aspect-[2/3]',
    partialsPath: 'plugins/games/partials',
    gridCoverPartial: 'box3d-grid.ejs',
    customCover: () => ({ mode: 'texture', url: '/uploads/items/item-full.jpg', small: '/uploads/items/item-small.jpg', geometry: { width: 1061, height: 680, front: 484, spine: 96 } })
  };
  const html = await ejs.renderFile(COVER_VIEW, coverLocals(plugin));
  assert.match(html, /item-small\.jpg/);
  assert.doesNotMatch(html, /item-full\.jpg/);
  const item = { title: 'T', cover_image: 'c', box3d_source: 'texture', box3d_texture: '/uploads/items/item-full.jpg', box3d_thumb: '/uploads/items/item-small.jpg', box3d_geometry: 'width=1061,height=680,front=484,spine=96' };
  assert.equal(gamesPlugin.spineArt!(item, {})!.url, '/uploads/items/item-small.jpg');
});
