import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, eventually, exportInstance, listedIds, listedTitles, saveItem, setupAdmin } from './fixtures';

const backend = backendFor('copy-condition');

// A type written by hand that had a "condition" field of its own before the core did.
const OWN_CONDITION_PLUGIN = `
import books from '../books/index';
export default { ...books, id: 'shelf', kind: 'ShelfBook', routePrefix: '/shelfbook', collectionType: 'shelf', label: 'Shelf',
  importers: [], apiRoutes: [], migrateItems: undefined, conditionParts: undefined, defaultFilters: ['condition'],
  storedFields: { ...books.storedFields, condition: { type: 'text' } },
  formFields: [...books.formFields.filter((f: any) => f.name !== 'condition').map((f: any) => ({ ...f })),
    { name: 'condition', label: 'State', type: 'select', showIn: ['edit', 'confirm', 'manual'], group: 'metadata', options: [{ value: 'good', label: 'Good' }, { value: 'worn', label: 'Worn' }] }] };
`;

describe('the condition of a copy', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  const grades = (state: Record<string, string>) => ({ condition_json: JSON.stringify(state) });
  const copies = async (title: string) => (await exportInstance(admin)).albums
    .filter(item => item.title === title)
    .map(item => [(item.condition || []).map((c: any) => `${c.part}=${c.grade}`).join(','), item.quantity])
    .sort();

  before(async () => {
    app = await startApp(backend!, {}, { files: { 'plugins/shelf/index.ts': OWN_CONDITION_PLUGIN } });
    admin = await setupAdmin(app);
    await enableModules(admin, ['music']);
  });
  after(async () => { await app?.stop(); });

  it('keeps copies in different states apart, and adds one more to the copy in the same state', async () => {
    const blue = { title: 'Blue', artist: 'Joni Mitchell' };
    await addMusic(admin, { ...blue, ...grades({ media: 'VG+', sleeve: 'NM', other: 'M' }) });
    await addMusic(admin, { ...blue, ...grades({}) });
    assert.deepEqual(await copies('Blue'), [['', 1], ['media=VG+,sleeve=NM', 1]]);
    // The type's own lookup answers with the rated copy first: the unrated one is the match.
    await addMusic(admin, blue);
    await addMusic(admin, { ...blue, ...grades({ media: 'VG+', sleeve: 'NM' }) });
    assert.deepEqual(await copies('Blue'), [['', 2], ['media=VG+,sleeve=NM', 2]]);
  });

  it('stores no grade posted around the form, and prints one from a backup as plain text', async () => {
    const grade = "');alert(1)//";
    await addMusic(admin, { title: 'Clouds', artist: 'Joni Mitchell', discogs_id: '7', 'condition[0][part]': 'media', 'condition[0][grade]': grade });
    assert.deepEqual(await copies('Clouds'), [['', 1]]);
    const backup = (await admin.get('/backup/collection/export')).json();
    backup.albums.find((item: any) => item.title === 'Clouds').condition = [{ part: 'media', grade }];
    assert.equal((await admin.postJson('/backup/collection/import', backup)).status, 200);
    const item = (await exportInstance(admin)).albums.find(a => a.title === 'Clouds');
    const page = (await admin.get(`/album/${item._id}`)).text;
    assert.match(page, /id="btnEstimate"/);
    for (const [, handler] of page.matchAll(/\bon[a-z]+="([^"]*)"/g)) assert.doesNotMatch(handler!, /alert\(1\)/);
  });

  it('exports the condition to a spreadsheet and reads it back', async () => {
    const sheet = (await admin.get('/backup/collection/export-csv')).text.replace(/^\ufeff/, '');
    assert.ok(sheet.split(/\r?\n/)[0]!.includes('Condition: Disc,Condition: Sleeve'));
    assert.ok(sheet.includes('Very Good Plus (VG+),Near Mint (NM)'));
  });

  it('filters on one part of the condition, and sets it on a selection', async () => {
    const id = async (title: string) => (await exportInstance(admin)).albums.filter(i => i.title === title).map(i => String(i._id));
    await addMusic(admin, { title: 'Court', artist: 'Joni Mitchell', ...grades({ media: 'P', sleeve: 'F' }) });
    await addMusic(admin, { title: 'Spark', artist: 'Joni Mitchell', ...grades({ media: 'F' }) });
    const on = (await admin.get('/create-plugin')).text.includes('Condition: Sleeve');
    assert.ok(on, 'the filter is offered in the settings');
    await admin.postJson('/create-plugin/customize/music', { filters: ['core:creator', 'condition:sleeve', 'condition:media'] });
    const found = async (query: string) => [...new Set(listedIds((await admin.get(`/collection?type=music&${query}`)).text))];
    assert.deepEqual(await found('nf_condition:sleeve=F'), await id('Court'), 'the disc graded F is not taken for the sleeve');
    assert.ok((await found('nf_condition:sleeve=__none__')).includes((await id('Spark'))[0]!));

    const ids = [...await id('Court'), ...await id('Spark')];
    const offered = (await admin.postJson('/api/collection/bulk-fields', { ids })).json().fields.filter((f: any) => f.name.startsWith('condition'));
    assert.deepEqual(offered.map((f: any) => [f.name, f.label]), [['condition:media', 'Condition: Disc'], ['condition:sleeve', 'Condition: Sleeve']]);
    assert.equal((await admin.postJson('/api/collection/edit-selected', { ids, field: 'condition:sleeve', value: 'nonsense' })).status, 400);
    assert.equal((await admin.postJson('/api/collection/edit-selected', { ids, field: 'condition:sleeve', value: 'M' })).json().updated, 2);
    assert.deepEqual([await copies('Court'), await copies('Spark')], [[['media=P,sleeve=M', 1]], [['media=F,sleeve=M', 1]]]);
    await admin.postJson('/api/collection/edit-selected', { ids, field: 'condition:media', value: '' });
    assert.deepEqual(await copies('Court'), [['sleeve=M', 1]]);
  });

  it('carries the settings that named the sleeve condition over', async () => {
    const backup = (await admin.get('/backup/collection/export')).json();
    const settings = Array.isArray(backup.settings) ? backup.settings[0] : backup.settings;
    settings.pluginCustomization = { music: { cornerField: 'sleeve_condition', cardFields: ['artist', 'sleeve_condition'], tableColumns: ['artist', 'sleeve_condition'], filters: { sleeve_condition: true } } };
    settings.savedFilters = [{ id: 'aa', name: 'Good sleeves', query: 'nf_sleeve_condition=M&type=music' }];
    backup.albums.find((i: any) => i.title === 'Court').condition = undefined;
    backup.albums.find((i: any) => i.title === 'Court').sleeve_condition = 'M';
    assert.equal((await admin.postJson('/backup/collection/import', backup)).status, 200);
    const dump = await exportInstance(admin);
    const { music } = dump.settings[0].pluginCustomization;
    assert.deepEqual([music.cornerField, music.cardFields, music.tableColumns, music.filters], ['condition', ['artist'], ['artist', 'condition'], { 'condition:sleeve': true }]);
    const view = dump.settings[0].savedFilters[0].query;
    const shown = new Set(listedIds((await admin.get(`/collection?${view}`)).text));
    assert.deepEqual([...shown].sort(), dump.albums.filter(i => ['Court', 'Spark'].includes(i.title)).map(i => String(i._id)).sort());
  });

  it('turns the sleeve condition of an older backup into the sleeve part', async () => {
    await addMusic(admin, { title: 'Hejira', artist: 'Joni Mitchell' });
    const backup = (await admin.get('/backup/collection/export')).json();
    const old = backup.albums.find((item: any) => item.title === 'Hejira');
    old.sleeve_condition = 'VG';
    delete old.condition;
    const reply = await admin.postJson('/backup/collection/import', backup);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(await copies('Hejira'), [['sleeve=VG', 1]]);
  });

  it('imports two rows rated differently as two copies, and the same file again as none', async () => {
    let runs = 0;
    // The last row is new each time: once it is there, the others have been dealt with.
    const importRows = async (rows: string[]) => {
      const last = `Last row ${++runs}`;
      const reply = await admin.postJson('/import/csv', {
        csv: ['Title;Artist;Disc;Cover', ...rows, `${last};X;;`].join('\n'), plugin: 'music', delimiter: ';',
        mapping: {
          title: { source: 'column', column: 'Title' }, artist: { source: 'column', column: 'Artist' }, media_type: { source: 'const', value: 'vinyl' },
          'condition:media': { source: 'column', column: 'Disc' }, 'condition:sleeve': { source: 'column', column: 'Cover' }
        }
      });
      assert.equal(reply.status, 202, reply.text);
      await eventually(() => copies(last), found => found.length === 1, last);
    };
    const mingus = ['Mingus;Joni;NM;', 'Mingus;Joni;P;', 'Mingus;Joni;;'];
    const three = [['', 1], ['media=NM', 1], ['media=P', 1]];
    await importRows(mingus);
    assert.deepEqual(await copies('Mingus'), three);
    await importRows(mingus);
    await importRows([...mingus].reverse());
    assert.deepEqual(await copies('Mingus'), three);

    // Rated on its sleeve alone until now: the file that also rates the disc is about it.
    await addMusic(admin, { title: 'Shadows', artist: 'Joni', ...grades({ sleeve: 'NM' }) });
    await importRows(['Shadows;Joni;VG+;NM', 'Shadows;Joni;;']);
    assert.deepEqual(await copies('Shadows'), [['', 1], ['sleeve=NM', 1]], 'one row is that copy, the other a second one');

    // Neither does a copy rated otherwise since bring its row back.
    const worst = (await exportInstance(admin)).albums.find(i => i.title === 'Mingus' && i.condition?.[0]?.grade === 'P');
    assert.equal((await admin.postJson('/api/collection/edit-selected', { ids: [worst._id], field: 'condition:media', value: 'F' })).json().updated, 1);
    await importRows(mingus);
    assert.deepEqual(await copies('Mingus'), [['', 1], ['media=F', 1], ['media=NM', 1]]);

    // The same line twice is one copy, whatever that copy was rated since.
    await addMusic(admin, { title: 'Hissing', artist: 'Joni', ...grades({ media: 'VG' }) });
    await importRows(['Hissing;Joni;;', 'Hissing;Joni;;']);
    assert.deepEqual(await copies('Hissing'), [['media=VG', 1]]);
  });

  it('adds one more to a copy whose grades the collection no longer shows', async () => {
    const turbulent = { title: 'Turbulent', artist: 'Joni Mitchell' };
    await addMusic(admin, { ...turbulent, ...grades({ media: 'NM', sleeve: 'VG' }) });
    assert.equal((await admin.postJson('/create-plugin/customize/music', { conditionParts: [] })).status, 200);
    await addMusic(admin, turbulent);
    assert.deepEqual(await copies('Turbulent'), [['media=NM,sleeve=VG', 2]]);
  });

  it('leaves the field of that name to a plugin written by hand, with its filter and through a restore', async () => {
    await enableModules(admin, ['music', 'shelf']);
    for (const [title, condition] of [['Fine', 'good'], ['Tired', 'worn']]) {
      assert.equal((await saveItem(admin, 'shelf', { title: title!, author: 'X', format: 'paperback', condition: condition! })).status, 302);
    }
    const shown = async () => listedTitles((await admin.get('/collection?type=shelf&nf_condition=worn')).text, await exportInstance(admin));
    assert.deepEqual(await shown(), ['Tired']);
    const backup = (await admin.get('/backup/collection/export')).json();
    assert.equal((await admin.postJson('/backup/collection/import', backup)).status, 200);
    assert.deepEqual(await shown(), ['Tired']);
  });
});
