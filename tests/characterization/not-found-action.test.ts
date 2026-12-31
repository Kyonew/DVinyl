import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { enableModules, setupAdmin } from './fixtures';

const backend = backendFor('not-found-action');

// A type with two sources reading ISBNs: one that can be asked to add a book it lacks, one
// that knows a single book. It is the books plugin otherwise.
const CATALOGUE_PLUGIN = `
import books from '../books/index';
import { NotFoundActionError } from '../../core/helpers';
const isbn = (query: string) => /^[0-9]{13}$/.test(query.replace(/[- ]/g, ''));
const added = new Set<string>();
const hit = (id: string, title: string) => ({ id, title, creator: 'Someone', year: '2020', source: 'catalogue' });
const catalogue = {
  id: 'catalogue', name: 'Catalogue', exactQuery: isbn, getDetails: async () => ({}),
  search: async (query: string) => (added.has(query.replace(/[- ]/g, '')) ? [hit('1', 'Freshly added')] : []),
  notFoundAction: {
    id: 'add', label: 'Add it to the catalogue', description: 'Anyone will see it.',
    available: async ({ identifier }: any) => !identifier.startsWith('979'),
    handler: async ({ identifier }: any) => {
      if (identifier.endsWith('0')) throw new NotFoundActionError('Your key cannot write', 403);
      if (identifier.endsWith('1')) throw new Error('secret detail');
      console.log('ADDED <' + identifier + '>');
      added.add(identifier);
    }
  }
};
const elsewhere = { id: 'elsewhere', name: 'Elsewhere', exactQuery: isbn, getDetails: async () => ({}),
  search: async (query: string) => (query.includes('9780000000002') ? [hit('2', 'Known elsewhere')] : []) };
export default { ...books, id: 'shelf', kind: 'ShelfBook', routePrefix: '/shelfbook', collectionType: 'shelf', label: 'Shelf',
  importers: [], apiRoutes: [], migrateItems: undefined, storedFields: { ...books.storedFields },
  formFields: books.formFields.map((f: any) => ({ ...f })), sources: [catalogue, elsewhere] };
`;

describe('the action a source offers when nothing is found', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  const search = async (query: string) => (await admin.postForm('/search-shelf', { query, source: 'catalogue' })).text;
  const offered = (page: string) => page.includes('id="not-found-action-btn"');
  const selectedSource = (page: string) =>
    page.match(/<input type="radio" name="source" value="([^"]+)"[^>]*\bchecked\b/)?.[1];
  const act = (identifier: unknown, body: Record<string, unknown> = {}, client = admin) =>
    client.postJson('/add-shelf/not-found-action', { action: 'add', source: 'catalogue', identifier, ...body });

  before(async () => {
    app = await startApp(backend!, {}, { files: { 'plugins/shelf/index.ts': CATALOGUE_PLUGIN } });
    admin = await setupAdmin(app);
    await enableModules(admin, ['shelf']);
  });
  after(async () => { await app?.stop(); });

  it('is offered when the picked source misses an identifier, and for nothing else', async () => {
    const missed = await search('978-0-00-000000-9');
    assert.ok(offered(missed));
    assert.equal(selectedSource(missed), 'catalogue');
    assert.ok(!offered(await search('some title')), 'a title is not an identifier');
    const elsewhere = await search('9780000000002');
    assert.ok(elsewhere.includes('Known elsewhere'));
    assert.ok(offered(elsewhere), 'the picked source missed it even though another found it');
    assert.ok(elsewhere.indexOf('Known elsewhere') < elsewhere.indexOf('id="not-found-action-btn"'),
      'the action sits below the results from the other source');
    assert.equal(selectedSource(elsewhere), 'catalogue', 'the picked source stays selected');
    assert.ok(!offered(await search('9790000000009')), 'the source says it is not available');
  });

  it('runs on what the source reads as an identifier only, then the search finds it', async () => {
    for (const wrong of ['not an isbn', '', null, { $ne: null }, '97800000000091']) {
      assert.equal((await act(wrong)).status, 400, JSON.stringify(wrong));
    }
    assert.equal((await act('9790000000009')).status, 403);
    assert.equal((await act('9780000000009', { source: 'elsewhere' })).status, 404);
    assert.equal((await act('9780000000009', { action: 'other' })).status, 404);
    assert.ok(!app.logs().includes('ADDED'));
    const reply = await act('978-0-00-000000-9');
    assert.deepEqual([reply.status, reply.json().success], [200, true]);
    assert.ok(app.logs().includes('ADDED <9780000000009>'), 'handed over without its hyphens');
    assert.ok((await search('9780000000009')).includes('Freshly added'));
  });

  it('shows the message the source wrote, and keeps any other failure to the log', async () => {
    let reply = await act('9780000000010');
    assert.deepEqual([reply.status, reply.json().error], [403, 'Your key cannot write']);
    reply = await act('9780000000011');
    assert.equal(reply.status, 502);
    assert.ok(!reply.text.includes('secret detail'));
    assert.match(app.logs(), /Not-found action error for shelf: secret detail/);
  });

  it('is closed to someone who is not signed in', async () => {
    assert.notEqual((await act('9780000000003', {}, app.client())).status, 200);
    assert.ok(!app.logs().includes('ADDED <9780000000003>'));
  });
});
