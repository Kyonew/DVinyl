import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewShortcuts, VIEW_SHORTCUT_PREFIX } from '../core/savedFilters';

const games = {
  id: 'games', icon: 'gamepad', collectionType: 'games',
  fastAddOptions: [{ value: 'steelbook', label: 'media.steelbook', icon: 'fa-shield', color: '', url: '/add-games' }]
};

test('each saved view is a shortcut to the page it saved, under its own id', () => {
  const settings = { savedFilters: [{ id: 'a1', name: 'Consoles', query: 'nf_item_kind=console&type=games' }] };
  assert.equal(VIEW_SHORTCUT_PREFIX, 'view_');
  assert.deepEqual(viewShortcuts(settings, [games]), [{
    id: 'view_a1',
    label: 'Consoles',
    url: '/collection?nf_item_kind=console&type=games',
    query: 'nf_item_kind=console&type=games',
    icon: 'fa-gamepad',
    pluginId: 'games',
    module: 'games'
  }]);
});

test('a view takes the icon of the format it filters on, then of its type, then a bookmark', () => {
  const shortcuts = viewShortcuts({
    savedFilters: [
      { id: 'b2', name: 'Steelbooks', query: 'format=steelbook&type=games' },
      { id: 'c3', name: 'Recent', query: 'sort=added_desc' }
    ]
  }, [games]);
  const steelbooks = shortcuts[0]!;
  const everything = shortcuts[1]!;
  assert.equal(steelbooks.icon, 'fa-shield');
  assert.equal(everything.icon, 'fa-bookmark');
  assert.equal(everything.pluginId, undefined);
  assert.equal(everything.module, undefined);
});

test('a view of a type that no longer exists keeps its link and drops its type', () => {
  const orphan = viewShortcuts({ savedFilters: [{ id: 'd4', name: 'Gone', query: 'type=removed' }] }, [games])[0]!;
  assert.deepEqual([orphan.icon, orphan.pluginId, orphan.url], ['fa-bookmark', undefined, '/collection?type=removed']);
});

test('settings without well-formed views give no shortcut', () => {
  assert.deepEqual(viewShortcuts(undefined, [games]), []);
  assert.deepEqual(viewShortcuts({ savedFilters: 'nope' }, [games]), []);
  assert.deepEqual(viewShortcuts({ savedFilters: [{ id: 1, name: 'x' }] }, [games]), []);
});
