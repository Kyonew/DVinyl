import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// A variable translated along with its sentence ({{nombre}} for {{name}}) is never filled
// in: the reader sees the braces instead of the value.

const FOLDER = path.join(__dirname, '..', 'locales');
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(FOLDER, file), 'utf8'));

function texts(node: any, prefix = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]) =>
    (value && typeof value === 'object' ? texts(value, `${prefix}${key}.`) : [[prefix + key, String(value)] as [string, string]]));
}
const base = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '');
const variables = (text: string) => [...text.matchAll(/\{\{-?\s*(\w+)/g)].map(match => match[1]!);

const known = new Map<string, Set<string>>();
for (const [key, text] of texts(read('en.json'))) {
  known.set(base(key), new Set([...(known.get(base(key)) || []), ...variables(text)]));
}

for (const file of fs.readdirSync(FOLDER).filter(name => name.endsWith('.json') && name !== 'en.json')) {
  test(`${file} names its variables as the code does`, () => {
    const unknown = texts(read(file)).filter(([key]) => known.get(base(key))?.size).flatMap(([key, text]) =>
      variables(text).filter(name => name !== 'count' && !known.get(base(key))?.has(name)).map(name => `${key}: ${name}`));
    assert.deepEqual(unknown, []);
  });
}
