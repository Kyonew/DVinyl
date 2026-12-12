import { AiConfig, AiChatResult, AiContentPart, AiMessage } from './types';

export interface AiChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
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

/**
 * One request to an OpenAI-compatible `/chat/completions` endpoint.
 *
 * Deliberately not built on fetchJson: a provider puts the sentence that explains the
 * failure ("Invalid API key", "model not found", "insufficient credits") in the response
 * body, and fetchJson throws on the status before the body can be read. Showing that
 * sentence to the admin is the difference between a fixable problem and a mystery.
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
  const body = chatRequestBody(config, model, messages, options);

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    });
  } catch (err: any) {
    throw new AiError(err?.name === 'TimeoutError' ? 'AI request timed out' : `AI request failed: ${err?.message || err}`);
  }

  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw new AiError(providerMessage(payload, response.status), response.status);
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
