import assert from 'node:assert/strict';
import test from 'node:test';
import { pixelIcon, PIXEL_ICONS } from '../core/pixelIcons';
import { addConditionField, conditionOf } from '../core/copyCondition';
import { defaultTableColumnNames, getCardLines } from '../core/cardFields';
import { decoratePlugin } from '../core/pluginCustomization';
import { isCartridgePlatform } from '../plugins/games/gameMedia';
import games from '../plugins/games/index';
import music from '../plugins/music/index';
import books from '../plugins/books/index';
import dvds from '../plugins/dvds/index';
import boardgames from '../plugins/boardgames/index';
import lego from '../plugins/lego/index';

// A type as a collection has it, with what the Customize panel stored for it.
const shown = (plugin: any, cosmetics: any = {}) => {
  const copy = { ...plugin, formFields: [...plugin.formFields], storedFields: { ...plugin.storedFields } };
  addConditionField(copy);
  const map = { [plugin.id]: cosmetics };
  return decoratePlugin(copy, map, { pluginCustomization: map });
};

test('every part a type declares has a drawing', () => {
  for (const plugin of [games, music, books, dvds, boardgames, lego]) {
    for (const part of plugin.conditionParts || []) assert.ok(PIXEL_ICONS.includes(part.icon || ''), `${plugin.id}.${part.id}`);
  }
});

test('a game is a cartridge in a carton or a disc in a case, after its console', () => {
  const condition = [{ part: 'game', grade: '4' }, { part: 'box', grade: 'missing' }];
  const icons = (platform: string) => conditionOf(shown(games), { platform, condition }).map(r => r.icon);
  assert.deepEqual(icons('Super Nintendo'), ['cartridge', 'box']);
  assert.deepEqual(icons('PlayStation 2'), ['disc', 'case']);
  for (const p of ['Neo Geo CD', 'PC Engine CD', 'Sega Saturn']) assert.equal(isCartridgePlatform(p), false, p);
  for (const p of ['Neo Geo', 'Game Boy Advance', 'Nintendo Switch']) assert.equal(isCartridgePlatform(p), true, p);
});

test('a renamed part keeps its drawing, an added one gets the plain tag', () => {
  const plugin = shown(music, { conditionParts: [{ id: 'media', label: 'Galette' }, { id: 'obi', label: 'OBI' }] });
  const rows = conditionOf(plugin, { condition: [{ part: 'media', grade: 'NM' }, { part: 'obi', grade: 'VG' }] });
  assert.deepEqual(rows.map(r => r.icon), ['record', 'part']);
});

test('the icons come on top of the lines of text, on a rated copy only, and add no table column', () => {
  const plugin = shown(music);
  const item = { artist: 'Nina Simone', format_type: 'LP', variant_color: 'Red' };
  assert.equal(getCardLines(plugin, item).length, 3);
  const rated = getCardLines(plugin, { ...item, condition: [{ part: 'media', grade: 'NM' }] });
  assert.deepEqual(rated.map(l => l.style).filter(s => s === 'icons').length, 1);
  assert.equal(rated.length, 4);
  assert.equal(defaultTableColumnNames(plugin).includes('condition'), false);
});

test('an icon is a few paths, and an unknown name draws the plain tag', () => {
  assert.equal(pixelIcon('nope"><script>'), pixelIcon('part'));
  assert.ok((pixelIcon('console').match(/<path/g) || []).length <= 6);
});

test('card fields saved before the condition existed still get the icons, until unticked', () => {
  const styles = (cosmetics: any) => getCardLines(shown(music, cosmetics), { artist: 'Nina Simone', condition: [{ part: 'media', grade: 'NM' }] }).map(l => l.style);
  assert.deepEqual(styles({ cardFields: ['artist'] }), ['text', 'icons']);
  assert.deepEqual(styles({ cardFields: ['artist'], hideConditionIcons: true }), ['text']);
  assert.deepEqual(styles({ conditionParts: [] }), ['text']);
});
