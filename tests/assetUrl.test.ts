import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetUrlIn, cssUrl } from '../core/assetUrl';

test('an asset address carries a fingerprint of its content, so a cache never serves an older copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-url-'));
  try {
    fs.mkdirSync(path.join(root, 'styles'));
    const file = path.join(root, 'styles', 'box3d.css');
    fs.writeFileSync(file, '.a{}');
    const first = assetUrlIn(root)('/styles/box3d.css');
    assert.match(first, /^\/styles\/box3d\.css\?v=[0-9a-f]{10}$/);
    assert.equal(assetUrlIn(root)('/styles/box3d.css'), first);
    fs.writeFileSync(file, '.a{color:red}');
    assert.notEqual(assetUrlIn(root)('/styles/box3d.css'), first);
    // A missing file keeps its plain address rather than breaking the page.
    assert.equal(assetUrlIn(root)('/styles/none.css'), '/styles/none.css');
    // Nothing outside the folder is read.
    assert.equal(assetUrlIn(root)('/../etc/passwd'), '/../etc/passwd');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an address written into a stylesheet cannot close its url() early, and still leads to the same picture', () => {
  assert.equal(cssUrl("/covers/Assassin's Creed (EU).png?w=1&h=2"), "url('/covers/Assassin%27s%20Creed%20%28EU%29.png?w=1&h=2')");
  const crafted = cssUrl("/x');position:fixed;--y:url('\"\\\n");
  assert.equal(crafted, "url('/x%27%29;position:fixed;--y:url%28%27%22%5C%0A')");
  assert.equal(cssUrl('/already%20encoded.png'), "url('/already%20encoded.png')");
  assert.equal(cssUrl(undefined), "url('')");
});
