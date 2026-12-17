import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceFromProvider, pluginSources } from '../core/sources';
import { NotFoundActionError } from '../core/helpers';
import { NotFoundAction } from '../core/types';

const provider = {
  name: 'Example',
  search: async () => [],
  getDetails: async () => ({})
} as any;

test('sourceFromProvider keeps a source-declared not-found action', () => {
  const action: NotFoundAction = {
    id: 'example-add',
    label: 'Add it',
    handler: async () => ({})
  };
  const source = sourceFromProvider(provider, { id: 'example', notFoundAction: action });
  assert.equal(source.notFoundAction, action);
});

test('sources without a declared action keep it unset', () => {
  const source = sourceFromProvider(provider, { id: 'plain' });
  assert.equal(source.notFoundAction, undefined);
  const plugin: any = { id: 'example', sources: [source] };
  assert.equal(pluginSources(plugin)[0]?.notFoundAction, undefined);
});

test('NotFoundActionError carries the HTTP status for the generic endpoint', () => {
  const error = new NotFoundActionError('Cannot add it', 422);
  assert.equal(error.status, 422);
  assert.equal(error.message, 'Cannot add it');
  assert.equal(new NotFoundActionError('Nope').status, 400);
});
