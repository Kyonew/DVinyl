import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanCondition, conditionPartsFor, partsForKind, partsFromSubmission, sameCondition, conditionRows, kindOf, addConditionField,
  conditionFormField, gradeFromCell, gradeOptions, hasCopyCondition
} from '../core/copyCondition';
import { buildMapRow, fieldValue, importableFields, suggestMapping } from '../core/csvMapping';
import { sleeveSettingsPatch } from '../plugins/music/sleeveSettings';

const games: any = {
  id: 'games', conditionKindField: 'item_kind', storedFields: { item_kind: { type: 'text', default: 'game' } },
  conditionParts: [
    { id: 'game', label: 'condition.part_game', kinds: ['game'] },
    { id: 'controllers', label: 'condition.part_controllers', kinds: ['console'] },
    { id: 'packaging', label: 'condition.part_packaging' }
  ]
};
const music: any = { id: 'music', conditionScale: 'grades', conditionParts: [{ id: 'media', label: 'm' }, { id: 'sleeve', label: 's' }] };

test('the parts are the type\'s own unless the collection chose others, an empty list included', () => {
  assert.deepEqual(conditionPartsFor({}, music).map(p => p.id), ['media', 'sleeve']);
  assert.deepEqual(conditionPartsFor({ pluginCustomization: { music: { conditionParts: [{ id: 'obi', label: 'OBI' }] } } }, music).map(p => p.id), ['obi']);
  assert.deepEqual(conditionPartsFor({ pluginCustomization: { music: { conditionParts: [] } } }, music), []);
});

test('a kind of item only has its own parts, the shared ones and those with no kind', () => {
  const parts = conditionPartsFor({}, games);
  assert.deepEqual(partsForKind(parts, kindOf(games, { item_kind: 'console' })).map(p => p.id), ['controllers', 'packaging']);
  // An item with no kind stored reads as the field's default.
  assert.deepEqual(partsForKind(parts, kindOf(games, {})).map(p => p.id), ['game', 'packaging']);
});

test('what a form posts is kept to the parts given and the grades of the scale', () => {
  const parts = conditionPartsFor({}, music);
  assert.deepEqual(cleanCondition('{"sleeve":"NM","media":"VG+","obi":"M"}', parts, 'grades'), [{ part: 'media', grade: 'VG+' }, { part: 'sleeve', grade: 'NM' }]);
  assert.deepEqual(cleanCondition({ media: '4', sleeve: 'missing' }, parts, 'grades'), [{ part: 'sleeve', grade: 'missing' }]);
  assert.deepEqual(cleanCondition({ media: '4' }, parts, 'bar'), [{ part: 'media', grade: '4' }]);
  assert.deepEqual(cleanCondition('not json', parts, 'bar'), []);
});

test('two copies are the same only in the same state, nothing rated matching nothing rated', () => {
  const parts = conditionPartsFor({}, music);
  assert.equal(sameCondition(undefined, [], parts), true);
  assert.equal(sameCondition([{ part: 'media', grade: 'NM' }], [{ part: 'media', grade: 'NM' }], parts), true);
  assert.equal(sameCondition([{ part: 'media', grade: 'NM' }], [], parts), false);
  assert.equal(sameCondition([{ part: 'media', grade: 'NM' }], [{ part: 'media', grade: 'VG' }], parts), false);
});

test('a grade of a part the collection no longer shows keeps no copy apart', () => {
  const stored = [{ part: 'media', grade: 'NM' }, { part: 'sleeve', grade: 'P' }];
  assert.equal(sameCondition(stored, [], []), true);
  assert.equal(sameCondition(stored, [{ part: 'media', grade: 'NM' }], [{ id: 'media', label: 'm' }]), true);
  assert.equal(sameCondition(stored, [], [{ id: 'media', label: 'm' }]), false);
});

test('a view gets the rated parts in order, with how good each is', () => {
  const rows = conditionRows(conditionPartsFor({}, music), [{ part: 'sleeve', grade: 'missing' }, { part: 'media', grade: 'VG' }], 'grades');
  assert.deepEqual(rows.map(r => [r.part.id, r.level, r.missing]), [['media', 3, false], ['sleeve', 0, true]]);
});

test('an admin\'s list keeps the ids, names the new parts, and is stored only when it differs', () => {
  assert.equal(partsFromSubmission([{ id: 'media', label: 'm' }, { id: 'sleeve', label: 's' }], music), null);
  const parts = partsFromSubmission([{ id: 'media', label: 'm' }, { label: 'Insert (OBI)' }, { label: 'Insert (OBI)' }], music)!;
  assert.deepEqual(parts.map(p => p.id), ['media', 'insert_obi', 'insert_obi_2']);
  assert.deepEqual(partsFromSubmission([], music), []);
  assert.equal(partsFromSubmission('nope', music), null);
});

test('every type carries the condition path and its form field once', () => {
  const plugin: any = { formFields: [], storedFields: {} };
  addConditionField(plugin);
  addConditionField(plugin);
  assert.equal(plugin.formFields.filter((f: any) => f.name === 'condition').length, 1);
  assert.equal(plugin.storedFields.condition.type, 'records');
  assert.equal(hasCopyCondition(plugin), true);
  const own: any = { formFields: [{ name: 'condition', type: 'select' }], storedFields: { condition: { type: 'text' } } };
  addConditionField(own);
  assert.equal(hasCopyCondition(own), false, 'a plugin written by hand keeps its own field');
  assert.equal(hasCopyCondition(undefined), false);
});

const settings = {};
const columns = () => importableFields({ ...music, formFields: [conditionFormField()], conditionParts: [
  { id: 'media', label: 'Disc', csvAliases: ['Media Condition'] }, { id: 'sleeve', label: 'Sleeve', csvAliases: ['sleeve_condition'] }
] } as any, settings).filter(f => f.conditionPart);

test('a spreadsheet has one column per part, written and read back the same', () => {
  const fields = columns();
  assert.deepEqual(fields.map(f => f.name), ['condition:media', 'condition:sleeve']);
  const item = { condition: [{ part: 'media', grade: 'VG' }, { part: 'sleeve', grade: 'missing' }] };
  const row: any = { title: 'Blue', a: fieldValue(item, fields[0]!), b: fieldValue(item, fields[1]!) };
  assert.equal(row.a, 'Very Good (VG)');
  const title: any = { name: 'title', label: 'Title', type: 'text', group: 'base' };
  const read = buildMapRow([title, ...fields], {
    title: { source: 'column', column: 'title' },
    'condition:media': { source: 'column', column: 'a' },
    'condition:sleeve': { source: 'column', column: 'b' }
  })(row);
  assert.deepEqual(read!.condition, item.condition);
});

test('a cell names a grade by its code or its words, Discogs\' included, VG and VG+ apart', () => {
  const grades = gradeOptions('grades');
  assert.equal(gradeFromCell('vg', grades), 'VG');
  assert.equal(gradeFromCell('VG+', grades), 'VG+');
  assert.equal(gradeFromCell('Near Mint (NM or M-)', grades), 'NM');
  assert.equal(gradeFromCell('No Cover', grades), 'missing');
  assert.equal(gradeFromCell('Not Graded', grades), undefined);
  assert.equal(gradeFromCell('4/5', gradeOptions('bar')), '4');
});

test('the column of the old sleeve condition feeds the sleeve', () => {
  assert.deepEqual(suggestMapping(['Sleeve_Condition', 'Media Condition'], columns()), {
    'condition:media': { source: 'column', column: 'Media Condition' },
    'condition:sleeve': { source: 'column', column: 'Sleeve_Condition' }
  });
});

test('only the saved views of music follow the sleeve condition to its part', () => {
  const posters = { id: 'a', name: 'Good posters', query: 'nf_sleeve_condition=good&type=posters' };
  assert.equal(sleeveSettingsPatch({ savedFilters: [posters] }), null, 'a no-code type may have a field of that name');
  const patch = sleeveSettingsPatch({ savedFilters: [posters, { id: 'b', name: 'NM', query: 'nf_sleeve_condition=NM&type=music' }] });
  assert.deepEqual(patch?.savedFilters.map((view: any) => view.query), [posters.query, 'nf_condition%3Asleeve=NM&type=music']);
});
