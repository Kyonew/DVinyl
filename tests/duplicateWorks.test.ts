import assert from 'node:assert/strict';
import test from 'node:test';
import { duplicateIds } from '../core/duplicateWorks';

const plugins = [
  { kind: 'Music', creatorField: 'artist', matchesLegacyItems: true },
  { kind: 'Dvd', creatorField: 'director' }
];

test('copies of one work are found across formats, by title and creator', () => {
  const items = [
    { _id: 'a', kind: 'Music', sort_title: 'abbey road', artist: 'The Beatles' },
    { _id: 'b', kind: 'Music', sort_title: 'abbey road', artist: ' the beatles' },
    { _id: 'c', kind: 'Music', sort_title: 'abbey road', artist: 'George Benson' },
    { _id: 'd', kind: 'Music', sort_title: 'let it be', artist: 'The Beatles' }
  ];
  assert.deepEqual(duplicateIds(items, plugins).sort(), ['a', 'b']);
});

test('the type is part of the work, and items predating types belong to the legacy one', () => {
  const items = [
    { _id: 'a', kind: 'Music', sort_title: 'heat', artist: '' },
    { _id: 'b', kind: 'Dvd', sort_title: 'heat', director: '' },
    { _id: 'c', sort_title: 'heat', artist: '' }
  ];
  assert.deepEqual(duplicateIds(items, plugins).sort(), ['a', 'c']);
});

test('an item held more than once is a duplicate on its own', () => {
  const items = [
    { _id: 'a', kind: 'Music', sort_title: 'blue', artist: 'Joni Mitchell', quantity: 2 },
    { _id: 'b', kind: 'Music', sort_title: 'hejira', artist: 'Joni Mitchell', quantity: 1 }
  ];
  assert.deepEqual(duplicateIds(items, plugins), ['a']);
});
