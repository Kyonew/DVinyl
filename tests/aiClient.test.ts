import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { aiChat, AiError, textPart, imagePart, retryAfterMs } from '../core/ai/client';
import { normalizeRetries, DEFAULT_AI_RETRIES } from '../core/ai/config';
import { AiConfig } from '../core/ai/types';

const config: AiConfig = {
  enabled: true, provider: 'openrouter', baseUrl: 'https://api.test/v1',
  model: 'test-model', visionModel: 'test-vision', apiKey: 'sk-test', fromEnv: false
};

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(handler: (url: string, init: any) => { status?: number; body: any; headers?: Record<string, string> }) {
  globalThis.fetch = (async (url: any, init: any) => {
    const { status = 200, body, headers = {} } = handler(String(url), init);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(headers),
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

// Reported in #273: Anthropic answers 400 "`temperature` is deprecated for this model" for
// claude-sonnet-5-5, which made "Test connection" fail.
test('retries once without temperature when the provider rejects it', async () => {
  const sentBodies: any[] = [];
  stubFetch((_url, init) => {
    const sent = JSON.parse(init.body);
    sentBodies.push(sent);
    if ('temperature' in sent) {
      return { status: 400, body: { error: { type: 'invalid_request_error', message: '`temperature` is deprecated for this model.' } } };
    }
    return { body: { choices: [{ message: { content: 'ok' } }], model: 'claude-sonnet-5-5' } };
  });

  const result = await aiChat(config, [{ role: 'user', content: 'hi' }]);

  assert.equal(result.text, 'ok');
  assert.equal(sentBodies.length, 2);
  assert.equal(sentBodies[0].temperature, 0.2);
  assert.equal('temperature' in sentBodies[1], false);
  assert.equal(sentBodies[1].max_tokens, 4096);
});

test('a request refused over its temperature keeps all its busy retries', async () => {
  const sentBodies: any[] = [];
  stubFetch((_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    if (sentBodies.length === 1) return { status: 400, body: { error: { message: '`temperature` is deprecated for this model.' } } };
    if (sentBodies.length === 2) return { status: 429, body: { error: { message: 'busy' } }, headers: { 'retry-after': '0' } };
    return { body: { choices: [{ message: { content: 'ok' } }] } };
  });
  const result = await aiChat({ ...config, retries: 1 }, [{ role: 'user', content: 'hi' }]);
  assert.equal(result.text, 'ok');
  assert.deepEqual(sentBodies.map(b => 'temperature' in b), [true, false, false]);
});

test('a provider that still complains about temperature without one is not asked a third time', async () => {
  let calls = 0;
  stubFetch(() => { calls++; return { status: 400, body: { error: { message: 'temperature is not supported' } } }; });
  await assert.rejects(aiChat({ ...config, retries: 3 }, [{ role: 'user', content: 'hi' }]), /temperature is not supported/);
  assert.equal(calls, 2);
});

test('does not retry a 400 that is not about temperature', async () => {
  let calls = 0;
  stubFetch(() => {
    calls++;
    return { status: 400, body: { error: { message: 'model not found' } } };
  });
  await assert.rejects(
    () => aiChat(config, [{ role: 'user', content: 'hi' }]),
    (err: AiError) => { assert.equal(err.status, 400); assert.match(err.message, /model not found/); return true; }
  );
  assert.equal(calls, 1);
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

// Retries. Each busy answer carries Retry-After: 0, so the tests do not wait.
const busy = { status: 429, body: { error: { message: 'Rate limited upstream' } }, headers: { 'retry-after': '0' } };
const ok = { body: { choices: [{ message: { content: 'ready' } }], model: 'test-model' } };
const quiet = () => { const warn = console.warn; console.warn = () => {}; return () => { console.warn = warn; }; };

test('a request turned away as busy is sent again, up to the configured retries', async () => {
  const restore = quiet();
  let calls = 0;
  stubFetch(() => (++calls <= 2 ? busy : ok));
  try {
    const result = await aiChat({ ...config, retries: 2 }, [{ role: 'user', content: 'hi' }]);
    assert.equal(result.text, 'ready');
    assert.equal(calls, 3);
  } finally { restore(); }
});

test('once the retries are spent, the last busy answer is the error', async () => {
  const restore = quiet();
  let calls = 0;
  stubFetch(() => { calls++; return busy; });
  try {
    await assert.rejects(aiChat({ ...config, retries: 1 }, [{ role: 'user', content: 'hi' }]),
      (err: any) => err instanceof AiError && err.status === 429 && /Rate limited/.test(err.message));
    assert.equal(calls, 2);
  } finally { restore(); }
});

test('no retry without a retry count, nor for a request the provider calls wrong', async () => {
  let calls = 0;
  stubFetch(() => { calls++; return busy; });
  await assert.rejects(aiChat(config, [{ role: 'user', content: 'hi' }]));
  assert.equal(calls, 1, 'a config without retries sends once');

  calls = 0;
  stubFetch(() => { calls++; return { status: 401, body: { error: { message: 'Invalid API key' } } }; });
  await assert.rejects(aiChat({ ...config, retries: 3 }, [{ role: 'user', content: 'hi' }]));
  assert.equal(calls, 1, 'a 401 would fail the same way again');
});

test('every overloaded or gateway status is retried, Anthropic\'s 529 included', async () => {
  const restore = quiet();
  try {
    for (const status of [500, 502, 503, 504, 529]) {
      let calls = 0;
      stubFetch(() => (++calls === 1 ? { ...busy, status } : ok));
      await aiChat({ ...config, retries: 1 }, [{ role: 'user', content: 'hi' }]);
      assert.equal(calls, 2, `HTTP ${status}`);
    }
  } finally { restore(); }
});

test('a retry is not sent when too little of the timeout is left for it', async () => {
  let calls = 0;
  stubFetch(() => { calls++; return busy; });
  await assert.rejects(aiChat({ ...config, retries: 3 }, [{ role: 'user', content: 'hi' }], { timeoutMs: 3000 }));
  assert.equal(calls, 1);
});

test('no retry when the provider asks for a longer wait than a retry would give', async () => {
  let calls = 0;
  stubFetch(() => { calls++; return { ...busy, headers: { 'retry-after': '60' } }; });
  await assert.rejects(aiChat({ ...config, retries: 3 }, [{ role: 'user', content: 'hi' }], { timeoutMs: 120000 }));
  assert.equal(calls, 1);
});

test('options.retries overrides the config for one call', async () => {
  let calls = 0;
  stubFetch(() => { calls++; return busy; });
  await assert.rejects(aiChat({ ...config, retries: 3 }, [{ role: 'user', content: 'hi' }], { retries: 0 }));
  assert.equal(calls, 1);
});

test('Retry-After is read as seconds or as a date', () => {
  assert.equal(retryAfterMs('2'), 2000);
  assert.equal(retryAfterMs(null), undefined);
  assert.equal(retryAfterMs('soon'), undefined);
  const now = Date.parse('2026-12-12T10:00:00Z');
  assert.equal(retryAfterMs('Sat, 12 Dec 2026 10:00:03 GMT', now), 3000);
  assert.equal(retryAfterMs('Sat, 12 Dec 2026 09:00:00 GMT', now), 0);
});

test('a retry count is a whole number from 0 to 5, the default when missing or unreadable', () => {
  assert.equal(normalizeRetries(undefined), DEFAULT_AI_RETRIES);
  assert.equal(normalizeRetries(''), DEFAULT_AI_RETRIES);
  assert.equal(normalizeRetries('abc'), DEFAULT_AI_RETRIES);
  assert.equal(normalizeRetries({ $gt: 1 }), DEFAULT_AI_RETRIES);
  assert.equal(normalizeRetries('3'), 3);
  assert.equal(normalizeRetries(0), 0);
  assert.equal(normalizeRetries(2.7), 2);
  assert.equal(normalizeRetries(-1), 0);
  assert.equal(normalizeRetries(99), 5);
});
