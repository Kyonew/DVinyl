import { AiProviderId, AiProviderPreset } from './types';

/**
 * Every provider here speaks the OpenAI `POST {baseUrl}/chat/completions` shape, which is
 * why DVinyl needs one client and no per-provider adapters: Anthropic and Gemini both
 * publish OpenAI-compatible layers at the base URLs below.
 *
 * Model ids move fast. These are defaults to get someone started, not a recommendation,
 * and the admin panel lets any model id be typed in.
 */
export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    defaultVisionModel: 'openai/gpt-4o-mini',
    docsUrl: 'https://openrouter.ai/keys'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    defaultVisionModel: 'gpt-6-luna',
    docsUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-5-5',
    defaultVisionModel: 'claude-sonnet-5-5',
    docsUrl: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.6-flash',
    defaultVisionModel: 'gemini-3.6-flash',
    docsUrl: 'https://aistudio.google.com/apikey'
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    defaultModel: '',
    defaultVisionModel: '',
    docsUrl: ''
  }
];

export const DEFAULT_PROVIDER_ID: AiProviderId = 'openrouter';

/**
 * Model ids a provider has retired, each with the model that replaces it, per preset. A
 * retired id is answered with a 404, so a saved setting that still names one is moved to
 * its replacement at boot (see replaceRetiredAiModels). Only the presets: a custom
 * endpoint may still serve an id under its own retirement schedule.
 */
export const RETIRED_MODELS: Partial<Record<AiProviderId, Record<string, string>>> = {
  // OpenAI shuts gpt-4o-mini down on 14 Jan 2027. Moved ahead of that date, so an instance
  // updated only once before it keeps working; its successor reads images too.
  openai: {
    'gpt-4o-mini': 'gpt-6-luna',
    'gpt-4o-mini-2024-07-18': 'gpt-6-luna'
  },
  // Retired by Anthropic on 30 Nov 2026; the undated id went with the dated one.
  anthropic: {
    'claude-sonnet-4-5': 'claude-sonnet-5-5',
    'claude-sonnet-4-5-20250929': 'claude-sonnet-5-5'
  },
  // The first Gemini default, retired before 3.3.0; Google's 404 named its replacement.
  gemini: {
    'gemini-2.0-flash': 'gemini-3.6-flash'
  }
};

/** The model that replaces `model` when `provider` has retired it, else undefined. */
export function replacementFor(provider: string, model: string): string | undefined {
  const retired = RETIRED_MODELS[provider as AiProviderId];
  return retired && Object.prototype.hasOwnProperty.call(retired, model) ? retired[model] : undefined;
}

export function getProviderPreset(id: string): AiProviderPreset | undefined {
  return AI_PROVIDERS.find(p => p.id === id);
}
