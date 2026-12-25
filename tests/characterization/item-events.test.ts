import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, exportInstance, itemByTitle, setupAdmin } from './fixtures';

const backend = backendFor('item-events');

// Writes down what it hears, and writes to the item itself as a play counter would.
const LISTENER = `
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../../core/db';
import { eq } from '../../core/db/query';
const note = (line: any) => fs.appendFileSync(path.join(__dirname, 'heard.log'), JSON.stringify(line) + '\\n');
export default {
  integration: true, id: 'listener', name: 'Listener', listensTo: ['Music'],
  async onItemSaved(item: any, ctx: any) {
    note([ctx.created ? 'created' : 'saved', item.title, ctx.created ? [] : ctx.changed, ctx.previous?.title ?? null]);
    item.title = 'changed in place';
    if (ctx.previous) ctx.previous.title = 'changed in place';
    if (ctx.created) await db.items.updateOne(eq('_id', item._id), { set: { comments: 'played 3 times' } });
    if (item.artist === 'Trouble') throw new Error('integration down');
  },
  onItemDeleted(item: any) { note(['deleted', item.title]); },
  onItemsRestored(ctx: any) { note(['restored', ctx.collection === null ? 'instance' : 'collection']); }
};
`;
const WAITING = `export default { integration: true, id: 'waiting', name: 'Waiting', requiredEnvKeys: ['WAITING_URL'], onItemSaved() { throw new Error('should be off'); } };`;
const BROKEN = `export default { integration: true, id: 'other', name: 'Broken' };`;

describe('item events', { skip: !backend || backend.env.DB_DRIVER === 'mongodb' }, () => {
  let app: App;
  let admin: Client;
  let read = 0;

  /** What was heard since the last call, once `count` events came and none follows. */
  const heard = async (count: number): Promise<any[]> => {
    const file = path.join(app.root, 'plugins/listener/heard.log');
    const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(read) : []);
    for (let i = 0; i < 80 && lines().length < count; i++) await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => setTimeout(resolve, 700));
    const events = lines().map(line => JSON.parse(line));
    read += events.length;
    return events;
  };
  const edit = async (title: string, fields: Record<string, string>) => {
    const item = itemByTitle(await exportInstance(admin), title);
    const reply = await admin.postForm('/save-music', {
      mongo_id: item._id, title, artist: item.artist, media_type: item.media_type, quantity: '1', in_wishlist: 'false',
      images_json: '[]', tracklist_json: '[]', comments: item.comments || '', ...fields
    });
    assert.equal(reply.status, 302);
  };

  before(async () => {
    app = await startApp(backend!, {}, { files: {
      'plugins/listener/index.ts': LISTENER, 'plugins/waiting/index.ts': WAITING, 'plugins/broken/index.ts': BROKEN
    } });
    admin = await setupAdmin(app);
    await enableModules(admin, ['music', 'books']);
  });
  after(async () => { await app?.stop(); });

  it('loads an integration beside the types, off without its variables, refused when malformed', async () => {
    assert.match(app.logs(), /Integration\(s\): listener, waiting \(off, needs WAITING_URL\)/);
    assert.match(app.logs(), /plugins\/broken skipped:\s+- the id of an integration is its folder name/);
    assert.ok(!/>\s*Listener\s*</.test((await admin.get('/admin')).text), 'it is not something to collect');
  });

  it('tells a creation once, and never its own writes', async () => {
    await addMusic(admin, { title: 'Blue', artist: 'Joni Mitchell' });
    assert.deepEqual(await heard(1), [['created', 'Blue', [], null]]);
    const item = itemByTitle(await exportInstance(admin), 'Blue');
    assert.equal(item.comments, 'played 3 times', 'its own write landed, the copy it changed in place did not');
  });

  it('tells an edit by the fields that changed, and nothing when none did', async () => {
    await edit('Blue', { label: 'Reprise' });
    assert.deepEqual(await heard(1), [['saved', 'Blue', ['label'], 'Blue']]);
    await edit('Blue', { label: 'Reprise' });
    assert.deepEqual(await heard(0), []);
  });

  it('tells a received wish as a change, leaves the other kinds out', async () => {
    await addMusic(admin, { title: 'Hejira', artist: 'Joni Mitchell', in_wishlist: 'true' });
    await admin.postForm('/save-books', { title: 'Dune', author: 'Frank Herbert', format: 'paperback', quantity: '1', in_wishlist: 'false', images_json: '[]' });
    assert.deepEqual(await heard(1), [['created', 'Hejira', [], null]]);
    const wish = itemByTitle(await exportInstance(admin), 'Hejira');
    assert.equal((await admin.postJson(`/api/album/${wish._id}/move-to-collection`, {})).status, 200);
    const [event, ...rest] = await heard(1);
    assert.deepEqual([event[0], event[1], rest], ['saved', 'Hejira', []]);
    assert.ok(event[2].includes('in_wishlist'));
  });

  it('goes on after a failure, which the save never sees', async () => {
    await addMusic(admin, { title: 'Storm', artist: 'Trouble' });
    await addMusic(admin, { title: 'Calm', artist: 'Nobody' });
    assert.deepEqual((await heard(2)).map(e => e[1]), ['Storm', 'Calm']);
    assert.match(app.logs(), /\[ITEM EVENTS\] listener, item \w+ saved: integration down/);
  });

  it('tells a deletion, and a restore as a single event', async () => {
    const calm = itemByTitle(await exportInstance(admin), 'Calm');
    assert.equal((await admin.delete(`/api/album/${calm._id}`)).status, 200);
    assert.deepEqual(await heard(1), [['deleted', 'Calm']]);
    const backup = (await admin.get('/backup/collection/export')).json();
    assert.equal((await admin.postJson('/backup/collection/import', backup)).status, 200);
    assert.deepEqual(await heard(1), [['restored', 'collection']]);
    const instance = await exportInstance(admin);
    assert.equal((await admin.postJson('/backup/import', instance)).status, 200);
    assert.deepEqual(await heard(1), [['restored', 'instance']]);
  });
});
