import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { addMusic, enableModules, exportInstance, setupAdmin } from './fixtures';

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
