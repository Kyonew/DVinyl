import assert from 'node:assert/strict';
import test from 'node:test';
import { boxFor } from '../plugins/games/caseSizes';
import { parseGeometry } from '../plugins/games/box3d';
import gamesPlugin from '../plugins/games/index';
import { measureSpines } from '../core/spine';
import { cssUrl } from '../core/assetUrl';

const PS3_PRINT = 'width=1224,height=680,front=581,spine=65';
const MD_PRINT = 'width=1061,height=680,front=484,spine=96';
const size = (item: any, print = '') => {
  const { width, height, depth } = boxFor({ item_kind: 'game', format: 'physical', ...item }, parseGeometry(print));
  return [width, height, depth];
};
// The print of a platform's usual box, as ScreenScraper would have it.
const printOf = (platform: string) => {
  const { paper, depth } = boxFor({ platform });
  const [front, spine] = [Math.round(paper.width * 10), Math.round(depth * 10)];
  return { box3d_source: 'texture', box3d_texture: 't.jpg', box3d_geometry: `width=${front * 2 + spine},height=${Math.round(paper.height * 10)},front=${front},spine=${spine}` };
};
const shelfSpine = (item: any, reference = 200, games: any = {}) => {
  const items: any[] = [{ title: 'T', item_kind: 'game', format: 'physical', cover_image: 'c.jpg', ...item }];
  measureSpines(items, () => gamesPlugin, reference, { pluginSettings: { games } });
  return items[0].spine;
};
const printed = (platform: string, reference?: number) => shelfSpine({ platform, ...printOf(platform) }, reference);

test('a case has the size of its platform, in millimetres', () => {
  assert.deepEqual(size({ platform: 'PlayStation 3' }), [135, 171.5, 14]);
  assert.deepEqual(size({ platform: 'PlayStation 2' }), [135, 190, 14]);
  assert.deepEqual(size({ platform: 'Nintendo Switch' }), [104, 170, 10]);
  assert.deepEqual(size({ platform: 'Sega Mega Drive/Genesis' }), [128, 178, 26]);
  assert.deepEqual(size({ platform: 'Nintendo GameCube' }), [135, 190, 14]);
});

test('a platform is recognised whichever source named it', () => {
  for (const platform of ['Genesis', 'Megadrive', 'Sega Mega Drive / Genesis', 'sega mega drive']) {
    assert.deepEqual(size({ platform }), [128, 178, 26], platform);
  }
  assert.deepEqual(size({ platform: 'Xbox Series X|S' }), size({ platform: 'Xbox One' }));
});

test('the paper sits inside the plastic at its own size', () => {
  const ps3 = boxFor({ platform: 'PlayStation 3' }, parseGeometry(PS3_PRINT));
  // A 149 mm sleeve in a 171.5 mm case: the band of bare plastic is above it.
  assert.equal(ps3.paper.height, 149);
  assert.ok(ps3.paper.top > ps3.height - ps3.paper.top - ps3.paper.height);
  // Drawn undistorted: the paper's own proportions are the print's, within 2%.
  assert.ok(Math.abs(ps3.paper.width / ps3.paper.height / (581 / 680) - 1) < 0.02);
  const md = boxFor({ platform: 'Sega Mega Drive/Genesis' }, parseGeometry(MD_PRINT));
  assert.ok(Math.abs(md.paper.width / md.paper.height / (484 / 680) - 1) < 0.02);
});

test('a print of another shape than the platform\'s case keeps its own proportions', () => {
  const box = boxFor({ platform: 'PlayStation 3' }, parseGeometry('width=2200,height=680,front=1000,spine=200'));
  assert.ok(Math.abs(box.width / box.height - 1000 / 680) < 0.01);
  assert.ok(Math.abs(box.depth / box.height - 200 / 680) < 0.01);
});

test('a thicker case, for several discs, is as thick as its print says', () => {
  const [width, height, depth] = size({ platform: 'PlayStation 3' }, 'width=1290,height=680,front=581,spine=128');
  assert.deepEqual([width, height], [135, 171.5]);
  assert.equal(Math.round(depth!), 28);
});

test('an unknown platform without a print is a plain case', () => {
  assert.deepEqual(size({ platform: 'Some Console' }), [135, 190, 14]);
  assert.deepEqual(size({}), [135, 190, 14]);
});

test('a game stands on the shelf at true scale: as thin as it is tall, for real', () => {
  const ps3 = printed('PlayStation 3');
  assert.deepEqual([ps3.width, ps3.height], [13, 154]);
  const md = printed('Sega Mega Drive/Genesis');
  assert.deepEqual([md.width, md.height], [23, 160]);
  assert.equal(ps3.exact, true);
});

test('on a shelf scaled for records, a game still has a spine to point at', () => {
  assert.equal(printed('Nintendo Switch', 315).width, 8);
});

test('a box taller than the shelf keeps its proportions', () => {
  const neo = printed('Neo Geo AES', 190);
  assert.equal(neo.height, 180);
  assert.equal(neo.width, Math.round(180 * 43 / 219));
});

test('a game without its real spine keeps a width its name can be read at, as before', () => {
  const plain = { ...gamesPlugin, spineSizeFor: undefined, spineArt: undefined } as any;
  const before: any[] = [{ title: 'T', item_kind: 'game', format: 'physical', platform: 'PlayStation 3' }];
  measureSpines(before, () => plain, 315);
  const made = shelfSpine({ platform: 'PlayStation 3' }, 315);
  assert.equal(made.exact, undefined);
  assert.deepEqual([made.width, made.height, made.art.mode], [before[0].spine.width, before[0].spine.height, 'cover']);
});

test('turned off, the furniture is as it was, sizes included', () => {
  for (const item of [{ platform: 'PlayStation 3', ...printOf('PlayStation 3') }, { platform: 'PlayStation 2', item_kind: 'console' }]) {
    const spine = shelfSpine(item, 315, { box3d: false });
    assert.deepEqual([spine.exact, spine.round, spine.art], [undefined, undefined, undefined]);
    assert.ok(spine.width >= 20);
  }
});

test('editions with no known size keep the room their format takes', () => {
  assert.equal(gamesPlugin.spineSizeFor!({ platform: 'PlayStation 3', ...printOf('PlayStation 3'), format: 'collector' }, {}), null);
  assert.equal(gamesPlugin.spineSizeFor!({ platform: 'PlayStation 3', ...printOf('PlayStation 3'), format: 'digital' }, {}), null);
});

test('a console takes the room of its carton, not of a game', () => {
  assert.ok(shelfSpine({ item_kind: 'console', platform: 'PlayStation 5' }).width > 60);
});

test('the strip cut from the print is laid where the paper is on the spine', () => {
  const art: any = gamesPlugin.spineArt!({ title: 'T', platform: 'PlayStation 3', format: 'physical', box3d_source: 'texture', box3d_texture: 't.jpg', box3d_geometry: PS3_PRINT }, {});
  assert.equal(art.mode, 'strip');
  assert.ok(art.paper.top > 0.05 && art.paper.height < 0.9);
  assert.match(art.paper.around, /^#/);
});

test('a collector\'s print, which is the plain case\'s, is not stretched over its big box', () => {
  const art: any = gamesPlugin.spineArt!({ title: 'T', cover_image: 'c.jpg', platform: 'PlayStation 3', format: 'collector', box3d_source: 'texture', box3d_texture: 't.jpg', box3d_geometry: PS3_PRINT }, {});
  assert.equal(art.mode, 'cover');
});

test('a moulded case has rounded edges, a CD case, a hinged case and a carton do not', () => {
  for (const platform of ['PlayStation 2', 'PlayStation 3', 'PlayStation 4', 'PlayStation 5']) {
    assert.ok(boxFor({ platform }).round > 0, platform);
    assert.equal(printed(platform).round, true, platform);
  }
  for (const platform of ['PlayStation', 'Sega Mega Drive/Genesis', 'Nintendo 64']) {
    assert.equal(boxFor({ platform }).round, 0, platform);
    assert.equal(printed(platform).round, undefined, platform);
  }
});

test('the rounded edges are drawn as facets, only where the edges are rounded', async () => {
  const ejs = require('ejs');
  const facets = async (platform: string, mode: string) => {
    const cover = gamesPlugin.customCover!({ title: 'T', platform, box3d_source: 'texture', box3d_texture: 't.jpg', box3d_geometry: PS3_PRINT }, {});
    const html = await ejs.renderFile('plugins/games/partials/box3d.ejs', { cover, mode, title: 'T', itemImageUrl: (v: string) => v, cssUrl, t: (k: string) => k });
    assert.doesNotMatch(html, /NaN|undefined/);
    return (html.match(/box3d-facet/g) || []).length;
  };
  assert.equal(await facets('PlayStation 3', 'interactive'), 16);
  // A grid holds up to 200 boxes that never turn: only the edges that show.
  assert.equal(await facets('PlayStation 3', 'still'), 4);
  assert.equal(await facets('PlayStation', 'interactive'), 0);
});

test('a title and an address are text in the box, never markup', async () => {
  const cover = gamesPlugin.customCover!({ title: 'x', platform: 'PlayStation 3', cover_image: `https://x.test/a.jpg?a=1&copy=2"><b>'` }, {});
  const html = await require('ejs').renderFile('plugins/games/partials/box3d.ejs', { cover, mode: 'interactive', title: '<img src=x onerror=alert(1)> & co', itemImageUrl: (v: string) => v, cssUrl, t: (k: string) => k });
  assert.doesNotMatch(html, /<img|<b>/);
  assert.match(html, /&#60;img src=x/);
  assert.match(html, /a=1&(amp|#38);copy=2/);
});
