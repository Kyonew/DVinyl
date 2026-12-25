import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_PROVIDERS, getProviderPreset, DEFAULT_PROVIDER_ID, RETIRED_MODELS, replacementFor } from '../core/ai/providers';

test('every preset has a usable id, label and default model', () => {
  assert.ok(AI_PROVIDERS.length >= 5);
  for (const preset of AI_PROVIDERS) {
    assert.ok(preset.id.length > 0, 'id');
    assert.ok(preset.label.length > 0, `label for ${preset.id}`);
    if (preset.id !== 'custom') {
      assert.ok(preset.defaultModel.length > 0, `defaultModel for ${preset.id}`);
    }
  }
});

test('hosted presets carry an https base URL, custom carries none', () => {
  for (const preset of AI_PROVIDERS) {
    if (preset.id === 'custom') {
      assert.equal(preset.baseUrl, '');
    } else {
      assert.ok(preset.baseUrl.startsWith('https://'), `baseUrl for ${preset.id}`);
      assert.ok(!preset.baseUrl.endsWith('/'), `no trailing slash for ${preset.id}`);
    }
  }
});

test('the four named providers are present', () => {
  for (const id of ['openrouter', 'openai', 'anthropic', 'gemini']) {
    assert.ok(getProviderPreset(id), `missing ${id}`);
  }
});

test('getProviderPreset returns undefined for an unknown id', () => {
  assert.equal(getProviderPreset('nope'), undefined);
});

test('the default provider id resolves to a preset', () => {
  assert.ok(getProviderPreset(DEFAULT_PROVIDER_ID));
});

test('Anthropic defaults to claude-sonnet-5-5 and OpenAI to gpt-6-luna', () => {
  assert.equal(getProviderPreset('anthropic')!.defaultModel, 'claude-sonnet-5-5');
  assert.equal(getProviderPreset('anthropic')!.defaultVisionModel, 'claude-sonnet-5-5');
  assert.equal(getProviderPreset('openai')!.defaultModel, 'gpt-6-luna');
  assert.equal(getProviderPreset('openai')!.defaultVisionModel, 'gpt-6-luna');
});

test('no preset defaults to a model its provider has retired', () => {
  for (const preset of AI_PROVIDERS) {
    assert.equal(replacementFor(preset.id, preset.defaultModel), undefined, `defaultModel for ${preset.id}`);
    assert.equal(replacementFor(preset.id, preset.defaultVisionModel), undefined, `defaultVisionModel for ${preset.id}`);
  }
});

test('every retired model is replaced by one that is not retired itself', () => {
  for (const [provider, retired] of Object.entries(RETIRED_MODELS)) {
    for (const replacement of Object.values(retired)) {
      assert.equal(replacementFor(provider, replacement), undefined, `${provider}: ${replacement}`);
    }
  }
});

test('replacementFor names the successor of a retired id, on its own provider only', () => {
  assert.equal(replacementFor('anthropic', 'claude-sonnet-4-5'), 'claude-sonnet-5-5');
  assert.equal(replacementFor('anthropic', 'claude-sonnet-4-5-20250929'), 'claude-sonnet-5-5');
  assert.equal(replacementFor('gemini', 'gemini-2.0-flash'), 'gemini-3.6-flash');
  assert.equal(replacementFor('openai', 'gpt-4o-mini'), 'gpt-6-luna');
  assert.equal(replacementFor('openai', 'gpt-4o-mini-2024-07-18'), 'gpt-6-luna');
  assert.equal(replacementFor('openrouter', 'openai/gpt-4o-mini'), undefined, 'OpenRouter keeps serving it under its own id');
  assert.equal(replacementFor('anthropic', 'claude-haiku-4-5'), undefined, 'not retired');
  assert.equal(replacementFor('custom', 'claude-sonnet-4-5'), undefined, 'a custom endpoint keeps its own schedule');
  assert.equal(replacementFor('openrouter', 'claude-sonnet-4-5'), undefined, 'another provider');
  assert.equal(replacementFor('anthropic', 'constructor'), undefined, 'nothing inherited counts as an entry');
});
