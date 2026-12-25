import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertForNative } from '../core/extraFieldTransfer';
import { findNativeLookalikes, sanitizeExtraFields } from '../core/pluginExtraFields';

const text: any = { name: 'custom_000000000001', label: 'X', type: 'text' };

test('a value is turned into what the plugin field stores, or refused', () => {
  assert.deepEqual(convertForNative('180', text, { type: 'number' } as any), { ok: true, value: 180 });
  assert.deepEqual(convertForNative('7,5', text, { type: 'number' } as any), { ok: true, value: 7.5 });
  assert.equal(convertForNative('heavy', text, { type: 'number' } as any).ok, false);
  assert.deepEqual(convertForNative('EMI, Pallas', text, { type: 'tags' } as any), { ok: true, value: ['EMI', 'Pallas'] });
  assert.deepEqual(convertForNative(['a', 'b'], { ...text, type: 'tags' }, { type: 'text' } as any), { ok: true, value: 'a, b' });
  assert.equal(convertForNative(true, { ...text, type: 'boolean' }, { type: 'text' } as any).ok, false);
  assert.equal(convertForNative('', text, { type: 'text' } as any).ok, false);
});

test('a select is matched on how its options read', () => {
  const custom: any = { ...text, type: 'select', options: [{ value: 'twelve', label: '12"' }] };
  const native: any = { type: 'select', options: [{ value: '', label: '-' }, { value: '12"', label: 'sizes.twelve' }] };
  assert.deepEqual(convertForNative('twelve', custom, native), { ok: true, value: '12"' });
  assert.deepEqual(convertForNative('LP', text, { type: 'select', options: [{ value: 'lp', label: 'types.lp' }] } as any, k => (k === 'types.lp' ? 'LP' : k)), { ok: true, value: 'lp' });
  assert.equal(convertForNative('Box', text, native).ok, false);
});

test('a field kept on purpose beside its lookalike is no longer reported, and the choice survives a save', () => {
  const plugin: any = { id: 'music', formFields: [{ name: 'label', label: 'fields.label', type: 'text', showIn: ['edit'] }] };
  const def: any = { ...text, label: 'Label', keyVersion: 1 };
  assert.equal(findNativeLookalikes(plugin, [def], k => [k === 'fields.label' ? 'Label' : k]).length, 1);
  assert.equal(findNativeLookalikes(plugin, [{ ...def, keepBeside: 'label' }], k => [k === 'fields.label' ? 'Label' : k]).length, 0);
  const { fields } = sanitizeExtraFields([{ name: def.name, label: 'Label', keepBeside: 'label' }, { label: 'Other', keepBeside: 'title' }], plugin, [def]);
  assert.deepEqual(fields.map(f => f.keepBeside), ['label', undefined]);
});

test('a shorthand lands on the one option it starts (#232)', () => {
  const speed: any = { type: 'select', options: [{ value: '', label: 'common.not_specified' }, ...['33 ⅓ RPM', '45 RPM', '78 RPM'].map(v => ({ value: v, label: v }))] };
  const size: any = { type: 'select', options: ['7"', '10"', '12"'].map(v => ({ value: v, label: v })) };
  assert.deepEqual(convertForNative('33', text, speed), { ok: true, value: '33 ⅓ RPM' });
  assert.deepEqual(convertForNative('33 1/3', text, speed), { ok: true, value: '33 ⅓ RPM' });
  assert.deepEqual(convertForNative('33 1/3 rpm', text, speed), { ok: true, value: '33 ⅓ RPM' });
  assert.deepEqual(convertForNative('45', text, speed), { ok: true, value: '45 RPM' });
  assert.deepEqual(convertForNative('12', text, size), { ok: true, value: '12"' });
  assert.equal(convertForNative('3', text, speed).ok, false, 'not the start of a word');
  assert.equal(convertForNative('1', text, size).ok, false);
  const ambiguous: any = { type: 'select', options: [{ value: 'a', label: 'Mint' }, { value: 'b', label: 'Mint (sealed)' }, { value: 'c', label: 'Mint minus' }] };
  assert.deepEqual(convertForNative('mint', text, ambiguous), { ok: true, value: 'a' }, 'an exact label first');
  const twoWays: any = { type: 'select', options: [{ value: 'a', label: 'Very good' }, { value: 'b', label: 'Very good plus' }, { value: 'c', label: 'Very fine' }] };
  assert.equal(convertForNative('very', text, twoWays).ok, false, 'two options start the same way');
});

test('rows move under the columns of the plugin field, and none is left behind', () => {
  const rows = (options: [string, string][]): any => ({ ...text, type: 'rows', options: options.map(([value, label]) => ({ value, label })) });
  const native: any = { type: 'rows', columns: [{ name: 'title', label: 'c.title' }, { name: 'author', label: 'c.author' }, { name: 'pages', label: 'c.pages' }] };
  const spanish = (key: string) => ({ 'c.title': 'Título', 'c.author': 'Autor', 'c.pages': 'Páginas' } as Record<string, string>)[key] || key;
  const value = [{ _id: 'x', autor: 'Poul Anderson', titulo: 'Faith' }];
  assert.deepEqual(convertForNative(value, rows([['titulo', 'Título'], ['autor', 'Autor']]), native, spanish),
    { ok: true, value: [{ title: 'Faith', author: 'Poul Anderson' }] });
  assert.deepEqual(convertForNative([{ title: 'Faith' }], rows([['title', 'Title']]), native, spanish), { ok: true, value: [{ title: 'Faith' }] });
  // A column with nowhere to go blocks the move only when it holds something.
  const translated = rows([['title', 'Title'], ['translator', 'Translator']]);
  assert.equal(convertForNative([{ title: 'Faith', translator: 'Someone' }], translated, native).ok, false);
  assert.deepEqual(convertForNative([{ title: 'Faith', translator: '' }], translated, native), { ok: true, value: [{ title: 'Faith' }] });
  // Nor does a cell of a column removed from the field since go unnoticed.
  assert.equal(convertForNative([{ title: 'Faith', translator: 'Someone' }], rows([['title', 'Title']]), native).ok, false);
  assert.equal(convertForNative('Faith', text, native).ok, false);
  assert.equal(convertForNative(value, rows([['titulo', 'Título']]), { type: 'text' } as any).ok, false);
  assert.equal(convertForNative(value, rows([['titulo', 'Título']]), { type: 'tags' } as any).ok, false);
});
