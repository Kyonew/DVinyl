import { test, beforeEach, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'test-session-secret';

let encryptSecret: (plain: string) => string;
let resolveAiConfig: (typeof import('../core/ai/config'))['resolveAiConfig'];
let resolveTestConfig: (typeof import('../core/ai/config'))['resolveTestConfig'];
let isAiConfigured: (typeof import('../core/ai/config'))['isAiConfigured'];
let normalizeStoredBaseUrl: (typeof import('../core/ai/config'))['normalizeStoredBaseUrl'];
let storedKeyFollows: (typeof import('../core/ai/config'))['storedKeyFollows'];
let retiredModelSwaps: (typeof import('../core/ai/config'))['retiredModelSwaps'];

before(async () => {
  ({ encryptSecret } = await import('../core/ai/secret'));
  ({ resolveAiConfig, resolveTestConfig, isAiConfigured, normalizeStoredBaseUrl, storedKeyFollows, retiredModelSwaps } = await import('../core/ai/config'));
});

const AI_ENV = ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER'];

beforeEach(() => {
  for (const name of AI_ENV) delete process.env[name];
});

test('an absent stored document yields a disabled, unconfigured config', () => {
  const config = resolveAiConfig(null);
  assert.equal(config.enabled, false);
  assert.equal(config.apiKey, '');
  assert.equal(isAiConfigured(config), false);
});

test('stored values are used and the key is decrypted', () => {
  const config = resolveAiConfig({
    enabled: true,
    provider: 'openrouter',
    baseUrl: '',
    model: 'openai/gpt-4o-mini',
    visionModel: '',
    apiKeyEncrypted: encryptSecret('sk-stored')
  });
  assert.equal(config.enabled, true);
  assert.equal(config.apiKey, 'sk-stored');
  assert.equal(config.baseUrl, 'https://openrouter.ai/api/v1', 'falls back to the preset base URL');
  assert.equal(config.model, 'openai/gpt-4o-mini');
  assert.equal(config.fromEnv, false);
  assert.equal(isAiConfigured(config), true);
});

test('the environment overrides the stored key, base URL and model', () => {
  process.env.AI_API_KEY = 'sk-from-env';
  process.env.AI_BASE_URL = 'http://localhost:11434/v1';
  process.env.AI_MODEL = 'llama3';
  const config = resolveAiConfig({
    enabled: true,
    provider: 'openrouter',
    baseUrl: '',
    model: 'openai/gpt-4o-mini',
    visionModel: '',
    apiKeyEncrypted: encryptSecret('sk-stored')
  });
  assert.equal(config.apiKey, 'sk-from-env');
  assert.equal(config.baseUrl, 'http://localhost:11434/v1');
  assert.equal(config.model, 'llama3');
  assert.equal(config.fromEnv, true);
});

test('AI_API_KEY alone enables AI even with nothing stored', () => {
  process.env.AI_API_KEY = 'sk-from-env';
  process.env.AI_MODEL = 'gpt-4o-mini';
  const config = resolveAiConfig(null);
  assert.equal(config.enabled, true);
  assert.equal(isAiConfigured(config), true);
});

test('a trailing slash is stripped from the base URL', () => {
  process.env.AI_BASE_URL = 'http://localhost:11434/v1/';
  const config = resolveAiConfig(null);
  assert.equal(config.baseUrl, 'http://localhost:11434/v1');
});

test('an unknown provider falls back to the default preset', () => {
  const config = resolveAiConfig({
    enabled: true,
    provider: 'bogus',
    baseUrl: '',
    model: '',
    visionModel: '',
    apiKeyEncrypted: encryptSecret('sk-x')
  });
  assert.equal(config.provider, 'openrouter');
  assert.equal(config.model, 'openai/gpt-4o-mini', 'falls back to the preset default model');
});

test('a config with no model or no base URL is not configured', () => {
  assert.equal(isAiConfigured(resolveAiConfig({
    enabled: true, provider: 'custom', baseUrl: '', model: 'x',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-x')
  })), false, 'custom with no base URL');

  assert.equal(isAiConfigured(resolveAiConfig({
    enabled: true, provider: 'custom', baseUrl: 'http://h/v1', model: '',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-x')
  })), false, 'no model');
});

test('a disabled config is never configured, whatever it holds', () => {
  const config = resolveAiConfig({
    enabled: false, provider: 'openrouter', baseUrl: '', model: 'm',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-x')
  });
  assert.equal(isAiConfigured(config), false);
});

test('normalizeStoredBaseUrl keeps an explicit override only for the custom provider', () => {
  assert.equal(normalizeStoredBaseUrl('custom', '  http://localhost:11434/v1  '), 'http://localhost:11434/v1');
});

test('normalizeStoredBaseUrl drops a hosted preset\'s base URL even when the panel echoed it back', () => {
  // GET returns the *resolved* baseUrl (a preset default already filled in) for display,
  // not the raw stored one. A save must not trust that value back for a hosted preset,
  // or picking OpenRouter once permanently shadows every other provider's own endpoint.
  assert.equal(normalizeStoredBaseUrl('openrouter', 'https://openrouter.ai/api/v1'), '');
  assert.equal(normalizeStoredBaseUrl('anthropic', 'https://openrouter.ai/api/v1'), '', 'a stale value from a prior provider is dropped, not persisted');
});

test('visionModel falls back to the text model when unset', () => {
  const config = resolveAiConfig({
    enabled: true, provider: 'openrouter', baseUrl: '', model: 'my-model',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-x')
  });
  assert.equal(config.visionModel, 'my-model');
});

test('resolveTestConfig is configured from unsaved fields alone, nothing stored', () => {
  const config = resolveTestConfig({
    provider: 'anthropic', baseUrl: '', model: 'claude-sonnet-4-5', visionModel: '',
    apiKey: 'sk-fresh-unsaved'
  }, null);
  assert.equal(config.enabled, true, 'testing does not require the enable toggle');
  assert.equal(config.provider, 'anthropic');
  assert.equal(config.baseUrl, 'https://api.anthropic.com/v1');
  assert.equal(config.apiKey, 'sk-fresh-unsaved');
  assert.equal(isAiConfigured(config), true);
});

test('resolveTestConfig falls back to the stored key when the field is blank', () => {
  const config = resolveTestConfig({
    provider: 'anthropic', baseUrl: '', model: '', visionModel: '', apiKey: ''
  }, {
    enabled: false, provider: 'anthropic', baseUrl: '', model: 'claude-sonnet-4-5',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-already-stored')
  });
  assert.equal(config.apiKey, 'sk-already-stored');
  assert.equal(config.model, 'claude-sonnet-4-5');
});

test('resolveTestConfig ignores a hosted-preset baseUrl left over from a previous provider', () => {
  const config = resolveTestConfig({
    provider: 'anthropic', baseUrl: 'https://openrouter.ai/api/v1', model: '', visionModel: '',
    apiKey: 'sk-x'
  }, null);
  assert.equal(config.baseUrl, 'https://api.anthropic.com/v1');
});

test('resolveTestConfig never sends a held key to an endpoint other than its own', () => {
  const stored = {
    enabled: true, provider: 'openrouter', baseUrl: '', model: 'openai/gpt-4o-mini',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-stored-openrouter')
  };
  const elsewhere = resolveTestConfig({
    provider: 'custom', baseUrl: 'https://attacker.example/v1', model: 'x', visionModel: '', apiKey: ''
  }, stored);
  assert.equal(elsewhere.apiKey, '', 'the stored key stays with OpenRouter');

  process.env.AI_API_KEY = 'sk-from-env';
  const fromEnv = resolveTestConfig({
    provider: 'custom', baseUrl: 'https://attacker.example/v1', model: 'x', visionModel: '', apiKey: ''
  }, stored);
  assert.equal(fromEnv.apiKey, '', 'neither does the environment key');

  const typed = resolveTestConfig({
    provider: 'custom', baseUrl: 'https://attacker.example/v1', model: 'x', visionModel: '', apiKey: 'sk-typed'
  }, stored);
  assert.equal(typed.apiKey, 'sk-typed', 'a key typed for the new endpoint is used');

  const same = resolveTestConfig({
    provider: 'openrouter', baseUrl: '', model: '', visionModel: '', apiKey: ''
  }, stored);
  assert.equal(same.apiKey, 'sk-from-env', 'its own endpoint still gets the held key');
});

test('storedKeyFollows keeps the key only while the endpoint stays the same', () => {
  const stored = {
    enabled: true, provider: 'openrouter', baseUrl: '', model: 'openai/gpt-4o-mini',
    visionModel: '', apiKeyEncrypted: encryptSecret('sk-stored-openrouter')
  };
  assert.equal(storedKeyFollows(stored, { provider: 'openrouter', baseUrl: '' }), true, 'unchanged provider');
  assert.equal(storedKeyFollows(stored, { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }), true,
    'the preset URL the panel echoes back is the same endpoint');
  assert.equal(storedKeyFollows(stored, { provider: 'custom', baseUrl: 'https://attacker.example/v1' }), false, 'custom URL');
  assert.equal(storedKeyFollows(stored, { provider: 'openai', baseUrl: '' }), false, 'another hosted provider');

  const custom = { ...stored, provider: 'custom', baseUrl: 'http://localhost:11434/v1' };
  assert.equal(storedKeyFollows(custom, { provider: 'custom', baseUrl: 'http://localhost:11434/v1/' }), true, 'trailing slash');
  assert.equal(storedKeyFollows(custom, { provider: 'custom', baseUrl: 'http://other:11434/v1' }), false, 'another host');
});

test('retiredModelSwaps moves a saved retired model and vision model to their replacement', () => {
  const swaps = retiredModelSwaps({
    enabled: true, provider: 'anthropic', baseUrl: '', model: 'claude-sonnet-4-5',
    visionModel: 'claude-sonnet-4-5-20250929', apiKeyEncrypted: encryptSecret('sk-x')
  });
  assert.deepEqual(swaps, [
    { field: 'model', retired: 'claude-sonnet-4-5', replacement: 'claude-sonnet-5-5' },
    { field: 'visionModel', retired: 'claude-sonnet-4-5-20250929', replacement: 'claude-sonnet-5-5' }
  ]);
});

test('retiredModelSwaps leaves a model that is not retired, or not set, untouched', () => {
  assert.deepEqual(retiredModelSwaps({
    enabled: true, provider: 'anthropic', baseUrl: '', model: 'claude-haiku-4-5',
    visionModel: '', apiKeyEncrypted: ''
  }), []);
  assert.deepEqual(retiredModelSwaps({
    enabled: true, provider: 'anthropic', baseUrl: '', model: 'claude-opus-4-7',
    visionModel: 'claude-sonnet-4-5', apiKeyEncrypted: ''
  }), [{ field: 'visionModel', retired: 'claude-sonnet-4-5', replacement: 'claude-sonnet-5-5' }], 'only the retired field moves');
  assert.deepEqual(retiredModelSwaps(null), [], 'nothing stored');
});

test('retiredModelSwaps judges the provider the instance runs on, and spares a custom endpoint', () => {
  const stored = {
    enabled: true, provider: 'custom', baseUrl: 'http://gateway.local/v1', model: 'claude-sonnet-4-5',
    visionModel: '', apiKeyEncrypted: ''
  };
  assert.deepEqual(retiredModelSwaps(stored), [], 'a custom endpoint may still serve it');

  process.env.AI_PROVIDER = 'anthropic';
  assert.deepEqual(retiredModelSwaps(stored), [
    { field: 'model', retired: 'claude-sonnet-4-5', replacement: 'claude-sonnet-5-5' }
  ], 'AI_PROVIDER wins, as it does for every request');
});
