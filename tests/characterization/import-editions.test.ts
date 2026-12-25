import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, eventually, exportInstance, saveItem, setupAdmin } from './fixtures';

const backend = backendFor('import_editions');

// Discogs answering every search with the same release, which is rarely the one owned.
const DISCOGS = `
export class DiscogsProvider {
  name = 'Discogs';
  async search(query: string) { return [{ id: '55501', title: query, creator: 'Various', year: '', thumb: '' } as any]; }
  async getDetails(id: string) {
    return { title: 'Found', artist: 'Various', creator: 'Various', label: 'Found label', discogs_id: Number(id) } as any;
  }
}
`;

const REBRICKABLE = `
export class RebrickableProvider {
  name = 'Rebrickable';
  async search(query: string) { return [{ id: '7777-1', title: query, creator: 'City', year: '', thumb: '' } as any]; }
  async getDetails(id: string) { return { title: 'Found', creator: 'City', theme: 'City', pieces: 12, set_num: id } as any; }
  async searchImages() { return []; }
}
`;

describe('CSV import completed by a source that finds another edition', { skip: !backend }, () => {
  let app: App;
  let admin: Client;

  before(async () => {
    app = await startApp(backend!, { DISCOGS_TOKEN: 'none', REBRICKABLE_API_KEY: 'none' }, { files: { 'plugins/music/discogs.ts': DISCOGS, 'plugins/lego/rebrickable.ts': REBRICKABLE } });
    admin = await setupAdmin(app);
  });
  after(async () => { await app?.stop(); });

  let runs = 0;
  const importRow = async (row: string, type: string) => {
    const last = `Last row ${++runs}`;
    const reply = await admin.postJson('/import/csv', {
      csv: `Title;Artist;Release\n${row}\n${last};Various;${1000 + runs}`, plugin: 'music', delimiter: ';', type, enrich: true,
      mapping: {
        title: { source: 'column', column: 'Title' }, artist: { source: 'column', column: 'Artist' },
        discogs_id: { source: 'column', column: 'Release' }, media_type: { source: 'const', value: 'vinyl' }
      }
    });
    assert.equal(reply.status, 202, reply.text);
    await eventually(() => exportInstance(admin), dump => dump.albums.some(item => item.title === last), last);
  };
  const entries = async (title: string) => (await exportInstance(admin)).albums
    .filter(item => item.title === title)
    .map(item => [item.discogs_id, item.source_id || '', item.label || '']);

  for (const [type, in_wishlist] of [['collection', 'false'], ['wishlist', 'true']] as const) {
    it(`takes a bare title for the edition already there (${type})`, async () => {
      const title = `Bare ${type}`;
      await addMusic(admin, { title, artist: 'Various', discogs_id: '87173', in_wishlist });
      await importRow(`${title};;`, type);
      assert.deepEqual((await entries(title)).map(entry => entry[0]), [87173]);
    });

    it(`gives an item the release its row names, not the one found, and knows it again (${type})`, async () => {
      const title = `Named ${type}`;
      await addMusic(admin, { title, artist: 'Various', in_wishlist });
      await importRow(`${title};Various;87174`, type);
      const once = [[87174, '', 'Found label']];
      assert.deepEqual(await entries(title), once);
      await importRow(`${title};Various;87174`, type);
      assert.deepEqual(await entries(title), once);
    });

    it(`creates a row under its own release, without pointing at the one found (${type})`, async () => {
      const title = `Fresh ${type}`;
      await importRow(`${title};Various;87175`, type);
      assert.deepEqual(await entries(title), [[87175, '', 'Found label']]);
    });
  }

  it('writes a LEGO number as the row spells it', async () => {
    await enableModules(admin, ['music', 'lego']);
    await saveItem(admin, 'lego', { title: 'Fire Station', theme: 'City', format: 'built' });
    const reply = await admin.postJson('/import/csv', {
      csv: 'Name;Theme;Number\nFire Station;City;60110-1', plugin: 'lego', delimiter: ';', enrich: true,
      mapping: {
        title: { source: 'column', column: 'Name' }, theme: { source: 'column', column: 'Theme' },
        set_num: { source: 'column', column: 'Number' }, format: { source: 'const', value: 'built' }
      }
    });
    assert.equal(reply.status, 202, reply.text);
    const sets = async () => (await exportInstance(admin)).albums.filter(item => item.kind === 'Lego');
    const found = await eventually(sets, items => items.some(item => item.pieces === 12), 'the set to be completed');
    assert.deepEqual(found.map(item => [item.title, item.set_num]), [['Fire Station', '60110-1']]);
  });
});
