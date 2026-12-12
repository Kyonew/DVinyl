import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { aiChat, AiError, textPart, imagePart } from '../core/ai/client';
import { AiConfig } from '../core/ai/types';

const config: AiConfig = {
  enabled: true, provider: 'openrouter', baseUrl: 'https://api.test/v1',
  model: 'test-model', visionModel: 'test-vision', apiKey: 'sk-test', fromEnv: false
};

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(handler: (url: string, init: any) => { status?: number; body: any }) {
  globalThis.fetch = (async (url: any, init: any) => {
    const { status = 200, body } = handler(String(url), init);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body)
    } as any;
  }) as any;
}

test('posts to {baseUrl}/chat/completions with a bearer token', async () => {
  let seenUrl = '';
  let seenInit: any = null;
  stubFetch((url, init) => {
    seenUrl = url; seenInit = init;
    return { body: { choices: [{ message: { content: 'hello' } }], model: 'test-model' } };
  });

  const result = await aiChat(config, [{ role: 'user', content: 'hi' }]);

  assert.equal(seenUrl, 'https://api.test/v1/chat/completions');
  assert.equal(seenInit.method, 'POST');
  assert.equal(seenInit.headers.Authorization, 'Bearer sk-test');
  assert.equal(seenInit.headers['Content-Type'], 'application/json');
  const sent = JSON.parse(seenInit.body);
  assert.equal(sent.model, 'test-model');
  assert.deepEqual(sent.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(result.text, 'hello');
  assert.equal(result.model, 'test-model');
});

test('an options.model overrides the config model', async () => {
  let sent: any = null;
  stubFetch((_url, init) => {
    sent = JSON.parse(init.body);
    return { body: { choices: [{ message: { content: 'ok' } }] } };
  });
  await aiChat(config, [{ role: 'user', content: 'hi' }], { model: 'other-model' });
  assert.equal(sent.model, 'other-model');
});

test('omits the Authorization header when there is no key (local endpoints)', async () => {
  let seenInit: any = null;
  stubFetch((_url, init) => {
    seenInit = init;
    return { body: { choices: [{ message: { content: 'ok' } }] } };
  });
  await aiChat({ ...config, apiKey: '' }, [{ role: 'user', content: 'hi' }]);
  assert.equal(seenInit.headers.Authorization, undefined);
});

test('throws an AiError carrying the status and the provider message', async () => {
  stubFetch(() => ({ status: 401, body: { error: { message: 'Invalid API key' } } }));
  await assert.rejects(
    () => aiChat(config, [{ role: 'user', content: 'hi' }]),
    (err: AiError) => {
      assert.equal(err.status, 401);
      assert.match(err.message, /Invalid API key/);
      return true;
    }
  );
});

test('an aggregator\'s generic error carries the upstream reason, whatever shape it has', async () => {
  const cases: [any, RegExp][] = [
    [{ error: { message: 'Provider returned error', code: 429, metadata: { provider_name: 'Google AI Studio', raw: '{"error":{"message":"Resource exhausted, retry later"}}' } } },
      /Provider returned error \(Google AI Studio: Resource exhausted, retry later\)/],
    [{ error: { message: 'Provider returned error', metadata: { raw: 'model is temporarily rate-limited upstream' } } },
      /Provider returned error \(model is temporarily rate-limited upstream\)/],
    [{ error: { message: 'Provider returned error', metadata: { raw: { message: 'bad parameter' }, provider_name: 'Venice' } } },
      /\(Venice: bad parameter\)/],
    [{ error: { message: 'Invalid API key', metadata: {} } }, /^Invalid API key$/]
  ];
  for (const [body, expected] of cases) {
    stubFetch(() => ({ status: 502, body }));
    await assert.rejects(
      () => aiChat(config, [{ role: 'user', content: 'hi' }]),
      (err: AiError) => { assert.match(err.message, expected); return true; }
    );
  }
});

test('returns an empty string when the provider sends no choices', async () => {
  stubFetch(() => ({ body: { choices: [] } }));
  const result = await aiChat(config, [{ role: 'user', content: 'hi' }]);
  assert.equal(result.text, '');
});

/** The body aiChat sends for `config`, with `options`, to a stubbed endpoint. */
async function sentBody(cfg: AiConfig, options = {}): Promise<any> {
  let sent: any = null;
  stubFetch((_url, init) => {
    sent = JSON.parse(init.body);
    return { body: { choices: [{ message: { content: 'ok' } }] } };
  });
  await aiChat(cfg, [{ role: 'user', content: 'hi' }], options);
  return sent;
}

test('sends a temperature and max_tokens, unchanged, to every other provider and model', async () => {
  const cases: AiConfig[] = [
    config,
    { ...config, provider: 'openrouter', model: 'openai/gpt-6-luna' },
    { ...config, provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5' },
    { ...config, provider: 'custom', baseUrl: 'http://localhost:11434/v1', model: 'gpt-6-luna' },
    { ...config, provider: 'custom', model: 'claude-sonnet-5-5' },
    { ...config, provider: 'gemini', model: 'gemini-3.6-flash' },
    { ...config, provider: 'openai', model: 'gpt-4o-mini' },
    { ...config, provider: 'openai', model: 'gpt-4.1-mini' }
  ];
  for (const cfg of cases) {
    assert.deepEqual(await sentBody(cfg, { maxTokens: 200 }), {
      model: cfg.model, messages: [{ role: 'user', content: 'hi' }], temperature: 0.2, max_tokens: 200
    }, `${cfg.provider} ${cfg.model}`);
  }
});

test('sends no temperature to Claude 4.7 and later on Anthropic', async () => {
  for (const model of ['claude-sonnet-5-5', 'claude-opus-4-7', 'claude-opus-4-7-20260101', 'claude-opus-5']) {
    assert.deepEqual(await sentBody({ ...config, provider: 'anthropic', model }, { maxTokens: 200 }), {
      model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 200
    }, model);
  }
});

test('still sends a temperature to Claude models before 4.7 on Anthropic', async () => {
  for (const model of ['claude-haiku-4-5', 'claude-sonnet-4-5-20250929', 'claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest']) {
    const sent = await sentBody({ ...config, provider: 'anthropic', model });
    assert.equal(sent.temperature, 0.2, model);
    assert.equal(sent.max_tokens, 4096, model);
  }
});

test('judges the model of the request, so a vision model passed in options is covered too', async () => {
  const sent = await sentBody({ ...config, provider: 'anthropic', model: 'claude-haiku-4-5' }, { model: 'claude-sonnet-5-5' });
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.equal('temperature' in sent, false);
});

test('sends GPT-6 on OpenAI max_completion_tokens and reasoning off instead of max_tokens', async () => {
  for (const model of ['gpt-6-luna', 'gpt-6']) {
    assert.deepEqual(await sentBody({ ...config, provider: 'openai', model }, { maxTokens: 200 }), {
      model, messages: [{ role: 'user', content: 'hi' }], temperature: 0.2,
      max_completion_tokens: 200, reasoning_effort: 'none'
    }, model);
  }
});

test('sends multimodal content parts unchanged', async () => {
  let sent: any = null;
  stubFetch((_url, init) => {
    sent = JSON.parse(init.body);
    return { body: { choices: [{ message: { content: 'ok' } }] } };
  });
  await aiChat(config, [{
    role: 'user',
    content: [textPart('what is this'), imagePart('data:image/jpeg;base64,AAAA')]
  }]);
  assert.equal(sent.messages[0].content[0].type, 'text');
  assert.equal(sent.messages[0].content[1].type, 'image_url');
  assert.equal(sent.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,AAAA');
});
