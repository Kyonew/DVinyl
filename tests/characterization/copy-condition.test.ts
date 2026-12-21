import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, exportInstance, listedIds, setupAdmin } from './fixtures';

const backend = backendFor('copy-condition');

describe('the condition of a copy', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  const grades = (state: Record<string, string>) => ({ condition_json: JSON.stringify(state) });
  const copies = async (title: string) => (await exportInstance(admin)).albums
    .filter(item => item.title === title)
    .map(item => [(item.condition || []).map((c: any) => `${c.part}=${c.grade}`).join(','), item.quantity])
    .sort();

  before(async () => {
    app = await startApp(backend!);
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
});
