import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import {
  ADMIN, addMusic, enableModules, exportInstance, InstanceDump, itemByTitle, listedTitles, login, saveItem, setupAdmin
} from './fixtures';

const backend = backendFor('plugins');

const ALL_MODULES = ['music', 'books', 'dvd', 'games', 'lego', 'boardgames'];

async function save(client: Client, pluginId: string, fields: Record<string, string>) {
  const reply = await saveItem(client, pluginId, fields);
  assert.equal(reply.status, 302, `save-${pluginId} failed (${reply.status}): ${reply.text.slice(0, 300)}`);
  return reply;
}

const copies = (dump: InstanceDump, title: string) =>
  dump.albums.filter(item => item.title === title).map(item => item.quantity).sort();

describe('built-in item types', { skip: !backend }, () => {
  let app: App;
  let admin: Client;

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    await enableModules(admin, ALL_MODULES);
  });
  after(async () => { await app?.stop(); });

  it('stores each type under its own kind, served under its own route', async () => {
    await save(admin, 'books', { title: 'Dune', author: 'Frank Herbert', isbn: '978-0-441-17271-9', format: 'paperback', pages: '412' });
    await save(admin, 'dvd', { title: 'The Matrix', director: 'Wachowskis', format: 'bluray', tmdb_id: '603', zone: 'B' });
    await save(admin, 'games', { title: 'Zelda', developer: 'Nintendo', platform: 'switch', format: 'physical', igdb_id: '119388' });
    await save(admin, 'lego', { title: 'Millennium Falcon', theme: 'Star Wars', set_num: '75192-1', format: 'built', pieces: '7541' });
    await save(admin, 'boardgames', { title: 'Catan', designer: 'Klaus Teuber', bgg_id: '13', format: 'boxed' });
    await addMusic(admin, { title: 'Kind of Blue', artist: 'Miles Davis' });

    const dump = await exportInstance(admin);
    const expected: [string, string, string][] = [
      ['Dune', 'Book', '/book'], ['The Matrix', 'Dvd', '/dvd'], ['Zelda', 'Game', '/game'],
      ['Millennium Falcon', 'Lego', '/lego'], ['Catan', 'BoardGame', '/boardgame'], ['Kind of Blue', 'Music', '/album']
    ];
    for (const [title, kind, prefix] of expected) {
      const item = itemByTitle(dump, title);
      assert.equal(item.kind, kind);
      assert.equal((await admin.get(`${prefix}/${item._id}`)).status, 200, `${prefix}/${item._id}`);
    }

    const dune = itemByTitle(dump, 'Dune');
    assert.equal(dune.author, 'Frank Herbert');
    assert.equal(dune.pages, 412);
    assert.equal(itemByTitle(dump, 'Millennium Falcon').pieces, 7541);
    assert.equal(itemByTitle(dump, 'The Matrix').tmdb_id, 603);
    assert.equal(itemByTitle(dump, 'Zelda').igdb_id, 119388);
    assert.equal(itemByTitle(dump, 'Catan').bgg_id, '13');
  });

  it('lists one type at a time, or all of them', async () => {
    const dump = await exportInstance(admin);
    const shown = async (type: string) =>
      listedTitles((await admin.get(`/collection?type=${type}&sort=title_asc&limit=200`)).text, dump);
    assert.deepEqual(await shown('books'), ['Dune']);
    assert.deepEqual(await shown('dvd'), ['The Matrix']);
    assert.deepEqual(await shown('all'),
      ['Catan', 'Dune', 'Kind of Blue', 'The Matrix', 'Millennium Falcon', 'Zelda']);
  });

  it('hides a type whose module is turned off, without losing its items', async () => {
    await enableModules(admin, ['music', 'books']);
    const dump = await exportInstance(admin);
    const shown = listedTitles((await admin.get('/collection?type=all&sort=title_asc&limit=200')).text, dump);
    assert.deepEqual(shown, ['Dune', 'Kind of Blue']);
    assert.equal(dump.albums.length, 6);
    await enableModules(admin, ALL_MODULES);
  });

  it('matches book duplicates on the ISBN whatever its dashes, and keeps formats apart', async () => {
    await save(admin, 'books', { title: 'Dune (reprint title)', author: 'F. Herbert', isbn: '9780441172719', format: 'paperback' });
    await save(admin, 'books', { title: 'Dune', author: 'Frank Herbert', isbn: '9780441172719', format: 'hardcover' });
    const dump = await exportInstance(admin);
    assert.deepEqual(copies(dump, 'Dune'), [1, 2]);
    assert.ok(!dump.albums.some(item => item.title === 'Dune (reprint title)'));
  });

  it('keeps another disc zone or game platform apart', async () => {
    await save(admin, 'dvd', { title: 'The Matrix', director: 'Wachowskis', format: 'bluray', tmdb_id: '603', zone: 'b' });
    await save(admin, 'dvd', { title: 'The Matrix', director: 'Wachowskis', format: 'bluray', tmdb_id: '603', zone: 'A' });
    await save(admin, 'games', { title: 'Zelda', developer: 'Nintendo', platform: 'switch', format: 'physical', igdb_id: '119388' });
    await save(admin, 'games', { title: 'Zelda', developer: 'Nintendo', platform: 'wiiu', format: 'physical', igdb_id: '119388' });
    const dump = await exportInstance(admin);
    assert.deepEqual(copies(dump, 'The Matrix'), [1, 2]);
    assert.deepEqual(copies(dump, 'Zelda'), [1, 2]);
  });

  it('matches LEGO sets on their number and board games on their BGG id', async () => {
    await save(admin, 'lego', { title: 'Falcon (UCS)', theme: 'Star Wars', set_num: '75192-1', format: 'built' });
    await save(admin, 'lego', { title: 'Millennium Falcon', theme: 'Star Wars', set_num: '75192-1', format: 'sealed' });
    await save(admin, 'boardgames', { title: 'Settlers of Catan', designer: 'Klaus Teuber', bgg_id: '13', format: 'boxed' });
    const dump = await exportInstance(admin);
    assert.deepEqual(copies(dump, 'Millennium Falcon'), [1, 2]);
    assert.deepEqual(copies(dump, 'Catan'), [2]);
  });

  it('hands only the board games it can price to the estimate', async () => {
    // Added by hand: no BGG id, so nothing to look up on the marketplace. Nor is there
    // with an id that is not one, which must not reach the address the page calls.
    await save(admin, 'boardgames', { title: 'Family prototype', designer: 'Us', format: 'boxed' });
    await save(admin, 'boardgames', { title: 'Mistyped', designer: 'Us', bgg_id: '../../../logout', format: 'boxed' });
    await save(admin, 'boardgames', { title: 'Imported', designer: 'Us', bgg_id: ' 42 ', format: 'boxed' });

    const page = await admin.get('/collection?type=boardgames');
    assert.match(page.text, /\/api\/boardgames\/estimate/);

    const { success, albums } = (await admin.get('/api/boardgames/collection/ids')).json();
    assert.equal(success, true);
    assert.deepEqual(albums.map((a: any) => [a.bgg_id, a.quantity]), [['13', 2], ['42', 1]]);

    // Neither an id that is not a BGG number nor a game the collection does not hold
    // is looked up on BGG.
    for (const id of ['catan', '174430']) {
      assert.deepEqual((await admin.get(`/api/boardgames/estimate/${id}`)).json(), { success: false, error: 'Unavailable' });
    }
  });
});

describe('custom fields', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  type FieldLabel = 'Signed' | 'Audio' | 'Pressing plant' | 'Weight';
  let field: Record<FieldLabel, string>;

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
    const reply = await admin.postJson('/create-plugin/customize/music', {
      extraFields: [
        { label: 'Signed', type: 'boolean' },
        { label: 'Audio', type: 'select', options: ['Mono', 'Stereo'] },
        { label: 'Pressing plant', type: 'text' },
        { label: 'Weight', type: 'number' }
      ]
    });
    assert.deepEqual(reply.json(), { success: true });
    const [settings] = (await exportInstance(admin)).settings;
    field = Object.fromEntries(settings.pluginExtraFields.music.map((f: any) => [f.label, f.name])) as Record<FieldLabel, string>;

    await addMusic(admin, { title: 'Alpha', artist: 'A', [field.Signed]: 'on', [field.Audio]: 'mono', [field['Pressing plant']]: 'EMI Hayes', [field.Weight]: '180' });
    await addMusic(admin, { title: 'Beta', artist: 'B', [field.Audio]: 'stereo', [field['Pressing plant']]: 'Pallas', [field.Weight]: '140' });
    await addMusic(admin, { title: 'Gamma', artist: 'C' });
  });
  after(async () => { await app?.stop(); });

  const shown = async (params: Record<string, string>) => {
    const dump = await exportInstance(admin);
    const query = new URLSearchParams({ type: 'music', sort: 'title_asc', limit: '200', ...params });
    return listedTitles((await admin.get(`/collection?${query}`)).text, dump);
  };

  it('declares fields under generated keys and stores values under extra', async () => {
    const [settings] = (await exportInstance(admin)).settings;
    assert.deepEqual(settings.pluginExtraFields.music.map((f: any) => [f.label, f.type]),
      [['Signed', 'boolean'], ['Audio', 'select'], ['Pressing plant', 'text'], ['Weight', 'number']]);
    for (const name of Object.values(field)) assert.match(name, /^custom_[0-9a-f]{12}$/);
    assert.deepEqual(settings.pluginExtraFields.music[1].options,
      [{ value: 'mono', label: 'Mono' }, { value: 'stereo', label: 'Stereo' }]);

    const dump = await exportInstance(admin);
    assert.deepEqual(itemByTitle(dump, 'Alpha').extra, {
      [field.Signed]: true, [field.Audio]: 'mono', [field['Pressing plant']]: 'EMI Hayes', [field.Weight]: 180
    });
    assert.deepEqual(itemByTitle(dump, 'Gamma').extra, { [field.Signed]: false });
  });

  it('keeps the values of fields an edit does not post', async () => {
    const alpha = itemByTitle(await exportInstance(admin), 'Alpha');
    await saveItem(admin, 'music', {
      mongo_id: String(alpha._id), title: 'Alpha', artist: 'A', media_type: 'vinyl', tracklist_json: '[]',
      [field.Signed]: 'on', [field.Weight]: '200'
    });
    assert.deepEqual(itemByTitle(await exportInstance(admin), 'Alpha').extra, {
      [field.Signed]: true, [field.Audio]: 'mono', [field['Pressing plant']]: 'EMI Hayes', [field.Weight]: 200
    });
  });

  it('filters on a value, a range, filled in or empty', async () => {
    const param = (label: FieldLabel, suffix = '') => `xf_${field[label]}${suffix}`;
    assert.deepEqual(await shown({ [param('Audio')]: 'stereo' }), ['Beta']);
    assert.deepEqual(await shown({ [param('Signed')]: 'true' }), ['Alpha']);
    assert.deepEqual(await shown({ [param('Signed')]: 'false' }), ['Beta', 'Gamma']);
    assert.deepEqual(await shown({ [param('Weight', '_from')]: '150' }), ['Alpha']);
    assert.deepEqual(await shown({ [param('Weight', '_to')]: '150' }), ['Beta']);
    assert.deepEqual(await shown({ [param('Pressing plant')]: '__any__' }), ['Alpha', 'Beta']);
    assert.deepEqual(await shown({ [param('Pressing plant')]: '__none__' }), ['Gamma']);
  });

  it('sorts on a field and finds its values from the search box', async () => {
    assert.deepEqual(await shown({ sort: `xf:${field.Weight}_asc` }), ['Gamma', 'Beta', 'Alpha']);
    assert.deepEqual(await shown({ sort: `xf:${field.Weight}_desc` }), ['Alpha', 'Beta', 'Gamma']);
    assert.deepEqual(await shown({ search: 'hayes' }), ['Alpha']);
    assert.deepEqual(await shown({ search: 'Stereo' }), ['Beta'], 'a select field is searched by its label');
  });

  it('finds the same values from the search across collections', async () => {
    const found = async (q: string) => {
      const html = (await admin.get(`/search?q=${encodeURIComponent(q)}`)).text;
      const dump = await exportInstance(admin);
      return dump.albums.filter(item => html.includes(`/album/${item._id}"`)).map(item => item.title).sort();
    };
    assert.deepEqual(await found('hayes'), ['Alpha']);
    assert.deepEqual(await found('Stereo'), ['Beta'], 'a select field is searched by its label');
    assert.deepEqual(await found('nowhere'), []);

    // A contents list: one row per piece, as a collection of short stories would be typed in.
    const [settings] = (await exportInstance(admin)).settings;
    const saved = await admin.postJson('/create-plugin/customize/music', {
      extraFields: [...settings.pluginExtraFields.music, { label: 'Contents', type: 'rows', options: ['Title', 'Author'] }]
    });
    assert.deepEqual(saved.json(), { success: true });
    const contents = (await exportInstance(admin)).settings[0].pluginExtraFields.music.find((f: any) => f.label === 'Contents');
    const [titleColumn, authorColumn] = contents.options.map((o: any) => o.value);
    await addMusic(admin, {
      title: 'Delta', artist: 'D',
      [`${contents.name}_json`]: JSON.stringify([{ [titleColumn]: 'The Nightingale', [authorColumn]: 'Andersen' }])
    });
    assert.deepEqual(await found('nightingale'), ['Delta']);
    assert.deepEqual(await found('andersen'), ['Delta']);
    assert.deepEqual(await shown({ search: 'nightingale' }), ['Delta'], 'as on the collection page');
  });

  it('removes the declaration but keeps the stored values when fields are cleared', async () => {
    const reply = await admin.postJson('/create-plugin/customize/music', { extraFields: [] });
    assert.deepEqual(reply.json(), { success: true });
    const dump = await exportInstance(admin);
    assert.equal(dump.settings[0].pluginExtraFields?.music, undefined);
    assert.equal(itemByTitle(dump, 'Beta').extra[field['Pressing plant']], 'Pallas');
  });
});

describe('custom plugins', { skip: !backend }, () => {
  let app: App;
  let admin: Client;

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
  });
  after(async () => { await app?.stop(); });

  it('creates a plugin, stores its definition and grows its folder', async () => {
    const reply = await admin.postJson('/create-plugin/save', {
      label: 'Comics', creatorLabel: 'Writer',
      fields: [{ label: 'Issue', type: 'number' }, { label: 'Publisher', type: 'text' }]
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json().success, true);

    const dump = await exportInstance(admin);
    assert.equal(dump.customPlugins.length, 1);
    const [plugin] = dump.customPlugins;
    assert.equal(plugin.id, 'comics');
    assert.equal(plugin.kind, 'CustomComics');
    assert.equal(plugin.config.kind, 'CustomComics');
    assert.equal(plugin.config.creatorLabel, 'Writer');
    assert.deepEqual(plugin.config.fields.map((f: any) => [f.name, f.label, f.type]),
      [['issue', 'Issue', 'number'], ['publisher', 'Publisher', 'text']]);
    assert.ok(fs.existsSync(path.join(app.root, 'plugins', 'comics')));
  });

  it('adds and lists items of the new type once its module is on', async () => {
    await enableModules(admin, ['music', 'comics']);
    const page = await admin.get('/add-comics/manual');
    assert.equal(page.status, 200);
    const names = [...new Set([...page.text.matchAll(/<(?:input|select|textarea)[^>]*name="([^"$]+)"/g)].map(m => m[1]!))];
    const issue = names.find(n => n === 'issue');
    assert.ok(issue, `form fields: ${names.join(' ')}`);

    await save(admin, 'comics', { title: 'Watchmen', creator: 'Alan Moore', issue: '1', publisher: 'DC' });
    await save(admin, 'comics', { title: 'watchmen', creator: 'alan moore', issue: '1' });
    // The creator of a custom type is always stored as `creator`, and it is required.
    const refused = await saveItem(admin, 'comics', { title: 'Anonymous', issue: '2' });
    assert.equal(refused.status, 400, 'an add without its creator is refused as a bad form');
    assert.match(refused.text, /Writer/, 'the refusal names the field by its label');

    const dump = await exportInstance(admin);
    assert.ok(!dump.albums.some(a => a.title === 'Anonymous'));
    const item = itemByTitle(dump, 'Watchmen');
    assert.equal(item.kind, 'CustomComics');
    assert.equal(item.creator, 'Alan Moore');
    assert.equal(item.issue, 1);
    assert.equal(item.publisher, 'DC');
    assert.equal(item.quantity, 2, 'a custom type merges duplicates on title and creator');
    assert.deepEqual(
      listedTitles((await admin.get('/collection?type=comics&limit=200')).text, dump),
      ['Watchmen']
    );
  });

  it('refuses a new field named after a path of the core', async () => {
    const reply = await admin.postJson('/create-plugin/save', {
      label: 'Boxes', creatorLabel: 'Maker', fields: [{ label: 'Inside', type: 'text' }]
    });
    assert.notEqual(reply.json().success, true, reply.text);
  });

  it('keeps a new "Condition" field beside the condition of a copy', async () => {
    const reply = await admin.postJson('/create-plugin/save', {
      label: 'Watches', creatorLabel: 'Brand', fields: [{ label: 'Condition', type: 'select', options: ['Mint', 'Worn'] }]
    });
    assert.equal(reply.json().success, true, reply.text);
    const watches = (await exportInstance(admin)).customPlugins.find((p: any) => p.id === 'watches');
    assert.deepEqual(watches.config.fields.map((f: any) => [f.name, f.label]), [['condition_field', 'Condition']]);
    assert.equal((await admin.postJson('/create-plugin/delete/watches', {})).status, 200);
  });

  it('renames a field of an older plugin that a core path took, values and settings along', async () => {
    const dump: any = await exportInstance(admin);
    const comics = dump.customPlugins.find((p: any) => p.id === 'comics');
    comics.config.fields.push({ name: 'inside', label: 'Inside', type: 'text', group: 'metadata' });
    comics.config.fields.push({ name: 'purchase_currency', label: 'Paid in', type: 'text', group: 'metadata' });
    comics.config.fields.push({ name: 'condition', label: 'Condition', type: 'date', group: 'metadata' });
    const item = itemByTitle(dump, 'Watchmen');
    item.condition = '2020-05-04T00:00:00.000Z';
    item.inside = 'Top shelf';
    item.purchase_currency = 'Shells';
    dump.settings[0].pluginCustomization = { comics: { cardFields: ['inside', 'issue', 'condition'], detailFields: { inside: 'more' } } };
    dump.settings[0].savedFilters = [
      { id: 'a1', name: 'Bought in 2020', query: 'nf_condition_from=2020-01-01&nf_condition_to=2020-12-31&type=comics' },
      { id: 'a2', name: 'Another type', query: 'nf_condition=x&type=music' }
    ];
    const reply = await admin.postJson('/backup/import', dump);
    assert.equal(reply.status, 200, reply.text);
    admin = await login(app, ADMIN.email, ADMIN.password);

    const after = await exportInstance(admin);
    const restored = itemByTitle(after, 'Watchmen');
    assert.equal(restored.inside, undefined, 'the core path is free again');
    assert.equal(restored.inside_field, 'Top shelf');
    assert.equal(restored.purchase_currency, undefined, 'the core currency path is free again');
    assert.equal(restored.purchase_currency_field, 'Shells', 'and the value the field held went with it');
    const fields = after.customPlugins.find((p: any) => p.id === 'comics').config.fields.map((f: any) => f.name);
    assert.deepEqual(fields, ['issue', 'publisher', 'inside_field', 'purchase_currency_field', 'condition_field']);
    assert.equal(restored.condition, undefined, 'the condition of the copy has the path to itself');
    assert.equal(String(restored.condition_field).slice(0, 10), '2020-05-04');
    const cosmetics = after.settings[0].pluginCustomization.comics;
    assert.deepEqual(cosmetics.cardFields, ['inside_field', 'issue', 'condition_field']);
    assert.match((await admin.get(`/comics/edit/${restored._id}`)).text, /name="condition_field"/, 'the field is on the form');
    assert.deepEqual(cosmetics.detailFields, { inside_field: 'more' });
    assert.deepEqual(after.settings[0].savedFilters.map((v: any) => v.query),
      ['nf_condition_field_from=2020-01-01&nf_condition_field_to=2020-12-31&type=comics', 'nf_condition=x&type=music'],
      'a saved view follows the field of its own type');
    assert.deepEqual(listedTitles((await admin.get('/collection?type=comics&limit=200')).text, after), ['Watchmen'],
      'the item is no longer taken as stored in a box');
  });

  it('puts the value of an older collection dump in the renamed field', async () => {
    const backup = (await admin.get('/backup/collection/export')).json();
    const item = backup.albums.find((a: any) => a.title === 'Watchmen');
    item.inside = item.inside_field;
    delete item.inside_field;
    item.purchase_currency = item.purchase_currency_field;
    delete item.purchase_currency_field;
    item.condition = item.condition_field;
    delete item.condition_field;
    backup.metadata.version = '3.3.0';
    const reply = await admin.postJson('/backup/collection/import', backup);
    assert.equal(reply.status, 200, reply.text);
    const restored = itemByTitle(await exportInstance(admin), 'Watchmen');
    assert.equal(restored.inside, undefined);
    assert.equal(restored.inside_field, 'Top shelf');
    assert.equal(restored.purchase_currency, undefined);
    assert.equal(restored.purchase_currency_field, 'Shells');
    assert.deepEqual(restored.condition || [], []);
    assert.equal(String(restored.condition_field).slice(0, 10), '2020-05-04');
  });

  it('reads the settings of a collection dump by the names of the release that wrote it', async () => {
    const restore = async (version: string) => {
      const backup = (await admin.get('/backup/collection/export')).json();
      const settings = Array.isArray(backup.settings) ? backup.settings[0] : backup.settings;
      settings.pluginCustomization = { comics: { cardFields: ['issue', 'condition'], cornerField: 'condition', filters: { condition: true } } };
      settings.savedFilters = [{ id: 'b1', name: 'View', query: 'nf_condition_from=2020-01-01&type=comics' }];
      backup.metadata.version = version;
      const reply = await admin.postJson('/backup/collection/import', backup);
      assert.equal(reply.status, 200, reply.text);
      const { pluginCustomization, savedFilters } = (await exportInstance(admin)).settings[0];
      const { cardFields, cornerField, filters } = pluginCustomization.comics;
      return [cardFields, cornerField, filters, savedFilters[0].query];
    };
    assert.deepEqual(await restore('4.0.1'),
      [['issue', 'condition_field'], 'condition_field', { condition_field: true }, 'nf_condition_field_from=2020-01-01&type=comics']);
    assert.deepEqual(await restore('4.1.0'),
      [['issue', 'condition'], 'condition', { condition: true }, 'nf_condition_from=2020-01-01&type=comics'],
      'since 4.1.0 that name is the condition of the copy');
  });

  it('restores a collection whose items kept the value of a "Condition" field taken out of their plugin', async () => {
    const made = await admin.postJson('/create-plugin/save', { label: 'Coins', creatorLabel: 'Mint', fields: [{ label: 'Ref', type: 'text' }] });
    assert.equal(made.json().success, true, made.text);
    await enableModules(admin, ['music', 'comics', 'coins']);
    await save(admin, 'coins', { title: 'Drachma', creator: 'Athens', ref: '7' });
    for (const left of ['worn', ['worn', 'torn'], '2020-05-04T00:00:00.000Z']) {
      const backup = (await admin.get('/backup/collection/export')).json();
      backup.albums.find((a: any) => a.title === 'Drachma').condition = left;
      const reply = await admin.postJson('/backup/collection/import', backup);
      assert.equal(reply.status, 200, reply.text);
      const after = await exportInstance(admin);
      const coin = itemByTitle(after, 'Drachma');
      assert.deepEqual([after.albums.length, coin.ref, coin.condition || []], [backup.albums.length, '7', []]);
    }
  });
});
