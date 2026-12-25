import { AiConfig, AiChatResult, AiContentPart, AiMessage } from './types';
import { MAX_AI_RETRIES } from './config';

export interface AiChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** The whole call, retries and the waits between them included. */
  timeoutMs?: number;
  /** Overrides config.retries for this call. */
  retries?: number;
}

/** An error from the provider. `status` is the HTTP status when there was one. */
export class AiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AiError';
    if (status !== undefined) this.status = status;
  }
}

/** A model that reasons over a shelf photo needs longer than a metadata lookup. */
export const DEFAULT_TIMEOUT_MS = 30000;
/** Low but not zero: identification benefits from a little flexibility, invention does not. */
const DEFAULT_TEMPERATURE = 0.2;

/**
 * Statuses that mean "busy, try again" rather than "this request is wrong": rate limits
 * (a saturated free model answers 429), a gateway or upstream failure, and Anthropic's
 * 529 "overloaded". Anything else would fail the same way the next time.
 */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
/** The wait before a retry doubles from this, unless the provider names its own. */
const FIRST_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 8000;
/** A retry is only sent when at least this much of the timeout is left for it. */
const MIN_ATTEMPT_MS = 5000;

export const textPart = (text: string): AiContentPart => ({ type: 'text', text });
export const imagePart = (url: string): AiContentPart => ({ type: 'image_url', image_url: { url } });

/**
 * The detail an aggregator tucks under `error.metadata` when its own message is generic.
 * OpenRouter answers "Provider returned error" and puts the upstream's actual reason
 * (rate limited, data policy, a refused parameter) in `metadata.raw`, with the upstream's
 * name in `metadata.provider_name`.
 */
function upstreamDetail(body: any): string {
  const metadata = body?.error?.metadata;
  if (!metadata || typeof metadata !== 'object') return '';

  let raw = metadata.raw;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { /* a plain sentence, kept as is */ }
  }
  const detail = typeof raw === 'string' ? raw
    : typeof raw?.error?.message === 'string' ? raw.error.message
    : typeof raw?.message === 'string' ? raw.message
    : typeof raw?.error === 'string' ? raw.error
    : '';
  const reason = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!reason) return '';

  const provider = typeof metadata.provider_name === 'string' ? metadata.provider_name : '';
  return provider ? `${provider}: ${reason}` : reason;
}

/** Digs the useful sentence out of a provider error body, whatever shape it arrived in. */
function providerMessage(body: any, status: number): string {
  const message = body?.error?.message || body?.message || body?.error;
  const base = typeof message === 'string' && message ? message : `HTTP error! status: ${status}`;
  const detail = upstreamDetail(body);
  return detail && !base.includes(detail) ? `${base} (${detail})` : base;
}

/**
 * Claude 4.7 and later answer a temperature (or top_p, top_k) set to anything but its
 * default with a 400. Their ids read claude-<family>-<major>[-<minor>][-<date>], as in
 * claude-sonnet-5-5 or claude-opus-4-7; the older claude-3-5-sonnet form only names
 * models from before 4, which still take one.
 */
function claudeRefusesTemperature(model: string): boolean {
  const match = /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major > 4 || (major === 4 && minor >= 7);
}

/** gpt-6, gpt-6-luna... and not a later gpt-60. */
const isGpt6 = (model: string): boolean => /^gpt-6(?!\d)/.test(model);

/**
 * The request body: the same OpenAI shape for every endpoint, except for two families on
 * their own provider's preset, which refuse part of it with a 400.
 * - Claude 4.7 and later on Anthropic: no temperature is sent, so the model's default applies.
 * - GPT-6 on OpenAI: max_completion_tokens instead of max_tokens, and reasoning turned off,
 *   the only effort at which a temperature other than 1 is taken. It is also how the
 *   non-reasoning gpt-4o-mini it replaces as the default answered.
 */
function chatRequestBody(config: AiConfig, model: string, messages: AiMessage[], options: AiChatOptions) {
  const temperature = options.temperature ?? DEFAULT_TEMPERATURE;
  const maxTokens = options.maxTokens ?? 4096;
  if (config.provider === 'anthropic' && claudeRefusesTemperature(model)) {
    return { model, messages, max_tokens: maxTokens };
  }
  if (config.provider === 'openai' && isGpt6(model)) {
    return { model, messages, temperature, max_completion_tokens: maxTokens, reasoning_effort: 'none' };
  }
  return { model, messages, temperature, max_tokens: maxTokens };
}

/** A Retry-After header (seconds, or an HTTP date) as milliseconds, else undefined. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

type Attempt =
  | { ok: true; payload: any }
  | { ok: false; error: AiError; retryable: boolean; retryAfter?: number | undefined };

async function sendOnce(url: string, headers: Record<string, string>, body: string, timeoutMs: number): Promise<Attempt> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err: any) {
    // Not retried: a timeout has used up the time a retry would need, and an endpoint that
    // cannot be reached at all (a wrong URL, a local server that is off) should say so at once.
    const message = err?.name === 'TimeoutError' ? 'AI request timed out' : `AI request failed: ${err?.message || err}`;
    return { ok: false, error: new AiError(message), retryable: false };
  }

  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    return {
      ok: false,
      error: new AiError(providerMessage(payload, response.status), response.status),
      retryable: RETRYABLE_STATUSES.has(response.status),
      retryAfter: retryAfterMs(response.headers.get('retry-after'))
    };
  }
  return { ok: true, payload };
}

/**
 * One request to an OpenAI-compatible `/chat/completions` endpoint.
 *
 * Deliberately not built on fetchJson: a provider puts the sentence that explains the
 * failure ("Invalid API key", "model not found", "insufficient credits") in the response
 * body, and fetchJson throws on the status before the body can be read. Showing that
 * sentence to the admin is the difference between a fixable problem and a mystery.
 *
 * A request the provider turns away as busy is sent again, up to config.retries times,
 * waiting a little longer each time. One refused over its temperature is sent once more
 * without it, whatever the retry count. The timeout covers the whole call: a reverse proxy in
 * front of DVinyl cuts the page on its own clock, so retries only use what is left of it.
 */
export async function aiChat(
  config: AiConfig,
  messages: AiMessage[],
  options: AiChatOptions = {}
): Promise<AiChatResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // A local endpoint (Ollama, LM Studio) takes no key, and some reject the header outright.
  if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;

  const model = options.model || config.model;
  let body: Record<string, unknown> = chatRequestBody(config, model, messages, options);
  const url = `${config.baseUrl}/chat/completions`;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const wanted = Number(options.retries ?? config.retries ?? 0);
  const retries = Number.isFinite(wanted) ? Math.min(MAX_AI_RETRIES, Math.max(0, Math.floor(wanted))) : 0;

  let payload: any;
  let attempt = 0;
  while (true) {
    const outcome = await sendOnce(url, headers, JSON.stringify(body), Math.max(1, deadline - Date.now()));
    if (outcome.ok) {
      payload = outcome.payload;
      break;
    }
    // chatRequestBody only knows the models it names on their own provider. The same ones
    // behind an aggregator or a custom endpoint, and any later one, say so themselves.
    const refusesTemperature = outcome.error.status === 400 && /temperature/i.test(outcome.error.message);
    if ('temperature' in body && refusesTemperature && deadline - Date.now() >= MIN_ATTEMPT_MS) {
      const { temperature: _refused, ...rest } = body;
      body = rest;
      continue;
    }
    // A provider that asks for a longer wait than we would ever give would only turn an
    // earlier retry away again, so its answer stands.
    const delay = outcome.retryAfter ?? Math.min(FIRST_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
    if (!outcome.retryable || attempt >= retries || delay > MAX_RETRY_DELAY_MS || deadline - Date.now() - delay < MIN_ATTEMPT_MS) {
      throw outcome.error;
    }
    console.warn(`[AI] ${model} busy (HTTP ${outcome.error.status}), retry ${attempt + 1}/${retries} in ${delay} ms.`);
    await new Promise(resolve => setTimeout(resolve, delay));
    attempt++;
  }

  const choice = payload?.choices?.[0];
  const content = choice?.message?.content;
  const refusal = choice?.message?.refusal;
  return {
    text: typeof content === 'string' ? content : '',
    model: typeof payload?.model === 'string' ? payload.model : model,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : '',
    refusal: typeof refusal === 'string' ? refusal : ''
  };
}
