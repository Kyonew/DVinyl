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
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options.temperature ?? DEFAULT_TEMPERATURE,
    max_tokens: options.maxTokens ?? 4096
  };

  const post = async (requestBody: Record<string, unknown>): Promise<{ response: Response; payload: any }> => {
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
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
    return { response, payload };
  };

  let { response, payload } = await post(body);

  // Newer Claude models and OpenAI reasoning models refuse `temperature` with a 400
  // ("`temperature` is deprecated for this model"); one retry without it keeps older
  // models on the low default. Matching the message rather than a model-name list
  // avoids a list that goes stale with every release.
  if (response.status === 400 && /temperature/i.test(providerMessage(payload, response.status))) {
    const { temperature: _rejected, ...withoutTemperature } = body;
    ({ response, payload } = await post(withoutTemperature));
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
