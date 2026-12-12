import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneSpellingEach } from '../core/filterFields';
import { gamesPlugin, cleanPlatform } from '../plugins/games';

test('a console name loses the spaces around it, and keeps one between its words', () => {
  assert.equal(cleanPlatform('Xbox One '), 'Xbox One');
  assert.equal(cleanPlatform('  Xbox One'), 'Xbox One');
  assert.equal(cleanPlatform('Xbox  One'), 'Xbox One');
  assert.equal(cleanPlatform('PlayStation 5'), 'PlayStation 5');
});

test('a game is saved with a tidy console name', () => {
  const data: Record<string, any> = { title: 'Seed', platform: 'Xbox One ' };
  gamesPlugin.normalizeForSave!(data);
  assert.equal(data.platform, 'Xbox One');
  const none: Record<string, any> = { title: 'Seed' };
  gamesPlugin.normalizeForSave!(none);
  assert.equal('platform' in none, false, 'a form without the field leaves it alone');
  const blank: Record<string, any> = { platform: '   ' };
  gamesPlugin.normalizeForSave!(blank);
  assert.equal(blank.platform, 'other', 'as the boot pass files it');
});

test('the console menu lists a console once, whatever its spacing or case', () => {
  assert.deepEqual(oneSpellingEach(['Xbox One', 'Xbox One ', 'xbox one', 'Wii', ' ', null, 3]), ['Xbox One', 'Wii']);
  assert.deepEqual(oneSpellingEach(['Xbox One ', 'Xbox One']), ['Xbox One'], 'the tidy spelling is the one shown');
});
