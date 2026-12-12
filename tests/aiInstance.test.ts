import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../core/db';
import { eq } from '../core/db/query';
import { replaceRetiredAiModels } from '../core/ai/instance';

const original = {
  findOne: db.instanceSettings.findOne, updateOne: db.instanceSettings.updateOne, log: console.log
};
beforeEach(() => {
  for (const name of ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER']) delete process.env[name];
});
afterEach(() => {
  (db.instanceSettings as any).findOne = original.findOne;
  (db.instanceSettings as any).updateOne = original.updateOne;
  console.log = original.log;
});

/** Stands in for the instance settings document, and keeps every write and log line. */
function stub(ai: any) {
  const writes: { filter: any; patch: any; options: any }[] = [];
  const logged: string[] = [];
  (db.instanceSettings as any).findOne = async () => (ai ? { key: 'instance', ai } : null);
  (db.instanceSettings as any).updateOne = async (filter: any, patch: any, options: any) => {
    writes.push({ filter, patch, options });
    return { matched: 1, modified: 1 };
  };
  console.log = (...args: any[]) => { logged.push(args.join(' ')); };
  return { writes, logged };
}

test('a saved retired model is replaced in the stored settings at boot', async () => {
  const { writes, logged } = stub({
    enabled: true, provider: 'anthropic', baseUrl: '', model: 'claude-sonnet-4-5',
    visionModel: 'claude-sonnet-4-5-20250929', apiKeyEncrypted: 'v1:held:key:ciphertext'
  });
  await replaceRetiredAiModels();

  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]!.filter, eq('key', 'instance'));
  assert.deepEqual(writes[0]!.patch, { set: { 'ai.model': 'claude-sonnet-5-5', 'ai.visionModel': 'claude-sonnet-5-5' } });
  assert.equal(writes[0]!.options, undefined, 'never creates a settings document');
  assert.deepEqual(logged, [
    '[MIGRATION] AI model claude-sonnet-4-5 is retired, replaced by claude-sonnet-5-5.',
    '[MIGRATION] AI visionModel claude-sonnet-4-5-20250929 is retired, replaced by claude-sonnet-5-5.'
  ]);
});

test('a saved model that is not retired is left as it is, with nothing written or logged', async () => {
  const { writes, logged } = stub({
    enabled: true, provider: 'anthropic', baseUrl: '', model: 'claude-opus-4-7',
    visionModel: '', apiKeyEncrypted: ''
  });
  await replaceRetiredAiModels();
  assert.deepEqual(writes, []);
  assert.deepEqual(logged, []);
});

test('an instance with no AI settings is left alone', async () => {
  const { writes } = stub(null);
  await replaceRetiredAiModels();
  assert.deepEqual(writes, []);
});
