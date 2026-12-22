import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { setupAdmin } from './fixtures';
import { staticFileHeaders } from '../../core/uploadHeaders';

const backend = backendFor('avatar');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PAGE = '<script>document.title = "ran"</script>';

describe('profile pictures', { skip: !backend }, () => {
  let app: App;
  let admin: Client;
  const folder = () => path.join(app.root, 'public/uploads/avatars');
  const stored = () => (fs.existsSync(folder()) ? fs.readdirSync(folder()) : []);
  const upload = (content: string | Buffer, type: string, name: string) => {
    const form = new FormData();
    form.append('avatar', new Blob([content as any], { type }), name);
    return admin.postMultipart('/settings/upload-avatar', form);
  };

  before(async () => {
    app = await startApp(backend!);
    admin = await setupAdmin(app);
  });
  after(async () => { await app?.stop(); });

  it('refuses a page sent as a picture, whatever it is called', async () => {
    for (const name of ['x.html', 'x.svg', 'x.png']) {
      const reply = await upload(PAGE, 'image/png', name);
      assert.equal(reply.status, 400, name);
      assert.equal(reply.json().success, false);
    }
    assert.deepEqual(stored(), []);
  });

  it('names a picture after its bytes, not after the name it came with', async () => {
    const reply = await upload(PNG, 'image/jpeg', 'x.html');
    assert.equal(reply.status, 200);
    const avatar = reply.json().avatarPath;
    assert.match(avatar, /^\/uploads\/avatars\/avatar-[^/]+\.png$/);
    const served = await fetch(app.baseUrl + avatar);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.equal(served.headers.get('content-disposition'), null);
  });

  it('answers a picture over the size limit as an error the page can show', async () => {
    const reply = await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), 'image/png', 'big.png');
    assert.equal(reply.status, 400);
    assert.equal(reply.json().success, false);
  });

  it('never opens a page an older version stored, but still shows its pictures', async () => {
    fs.mkdirSync(folder(), { recursive: true });
    for (const name of ['old.html', 'old.SVG', 'old', 'old.xhtml']) {
      fs.writeFileSync(path.join(folder(), name), PAGE);
      for (const url of [`/uploads/avatars/${name}`, `/%75ploads/avatars/${name}`]) {
        const served = await fetch(app.baseUrl + url);
        assert.equal(served.status, 200, url);
        assert.equal(served.headers.get('content-type'), 'application/octet-stream', url);
        assert.equal(served.headers.get('content-disposition'), 'attachment', url);
      }
    }
    fs.writeFileSync(path.join(folder(), 'old.JPEG'), PNG);
    assert.equal((await fetch(`${app.baseUrl}/uploads/avatars/old.JPEG`)).headers.get('content-type'), 'image/jpeg');
  });

  it('recognises an upload however the folder is spelled, and leaves the files of the app alone', async () => {
    const at = (relative: string) => staticFileHeaders(path.join(__dirname, '../../public', relative))['Content-Disposition'];
    for (const file of ['uploads/avatars/a.html', 'UPLOADS/avatars/a.html', 'uploads./avatars/a.html']) assert.equal(at(file), 'attachment', file);
    for (const file of ['styles/a.css', 'vendor/a.js', 'ressources/a.svg']) assert.equal(at(file), undefined, file);
  });
});
