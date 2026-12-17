import assert from 'node:assert/strict';
import test from 'node:test';
import { anyEditionPatch, editionFields, namesEdition } from '../core/anyEdition';

const music: any = { id: 'music', kind: 'Music', externalIdField: 'discogs_id', copyDropFields: ['discogs_id', 'source', 'source_id'] };
const books: any = { id: 'books', kind: 'Book', externalIdField: 'hardcover_id', copyDropFields: ['isbn'] };

test('what names a release: the source pair, the barcode, the plugin id and what a copy drops', () => {
  assert.deepEqual(editionFields(books).sort(), ['barcode', 'hardcover_id', 'isbn', 'source', 'source_id']);
});

test('a record from Discogs loses its release, keeps the rest', () => {
  const item = { title: 'Abbey Road', artist: 'The Beatles', country: 'UK', source: 'discogs', source_id: '123', discogs_id: 123, barcode: '0094', source_values: { year: '1969' } };
  assert.equal(namesEdition(music, item), true);
  const patch = anyEditionPatch(music, item)!;
  assert.deepEqual(patch.set, { source: '', source_id: '', barcode: '', barcode_locked: false });
  assert.deepEqual(patch.unset.sort(), ['discogs_id', 'source_values']);
});

test('an item naming no release is left alone', () => {
  const item = { title: 'Abbey Road', source: '', source_id: '', barcode: ' ', discogs_id: null };
  assert.equal(namesEdition(music, item), false);
  assert.equal(anyEditionPatch(music, item), null);
});

test('a book typed in with only its ISBN names its printing', () => {
  const patch = anyEditionPatch(books, { title: 'Dune', isbn: '9780441013593' })!;
  assert.deepEqual(patch.unset, ['isbn']);
});
