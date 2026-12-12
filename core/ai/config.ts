import { AiConfig, AiProviderId } from './types';
import { getProviderPreset, DEFAULT_PROVIDER_ID, replacementFor } from './providers';
import { decryptSecret } from './secret';

/** The shape stored on InstanceSettings.ai. */
export interface StoredAiSettings {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  visionModel: string;
  apiKeyEncrypted: string;
  /** Absent on settings saved before 4.1.0, which then get DEFAULT_AI_RETRIES. */
  retries?: number;
}

/**
 * Free models are often busy: a request they turn away is sent again this many times by
 * default. Kept low, since every retry waits a little longer than the one before.
 */
export const DEFAULT_AI_RETRIES = 2;
export const MAX_AI_RETRIES = 5;

/** A retry count as stored or posted, brought back to a whole number from 0 to MAX_AI_RETRIES. */
export function normalizeRetries(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_AI_RETRIES;
  const count = Number(value);
  if (!Number.isFinite(count)) return DEFAULT_AI_RETRIES;
  return Math.min(MAX_AI_RETRIES, Math.max(0, Math.floor(count)));
}

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/, '');

/** Plaintext candidate values (already decrypted, already precedence-resolved between
 * two sources if there were any) that both resolveAiConfig and resolveTestConfig funnel
 * through the same environment-override + preset-fallback rules. */
interface AiCandidate {
  provider: string;
  baseUrl: string;
  model: string;
  visionModel: string;
  apiKey: string;
  retries: number;
}

/**
 * The environment-override and preset-fallback rules shared by every path that produces
 * an AiConfig, whatever fed the candidate values in (the stored document, or a pending
 * edit that was never saved).
 */
function resolveCandidate(candidate: AiCandidate, enabledFallback: boolean): AiConfig {
  const envKey = process.env.AI_API_KEY || '';
  const envBaseUrl = process.env.AI_BASE_URL || '';
  const envModel = process.env.AI_MODEL || '';
  const envProvider = process.env.AI_PROVIDER || '';
  const fromEnv = Boolean(envKey || envBaseUrl || envModel || envProvider);

  const providerId = envProvider || candidate.provider || DEFAULT_PROVIDER_ID;
  const preset = getProviderPreset(providerId) || getProviderPreset(DEFAULT_PROVIDER_ID)!;

  const baseUrl = stripTrailingSlash(envBaseUrl || candidate.baseUrl || preset.baseUrl);
  const model = envModel || candidate.model || preset.defaultModel;
  const visionModel = candidate.visionModel || model;
  const apiKey = envKey || candidate.apiKey;

  return {
    // A key supplied through the environment is an explicit act of configuration, so it
    // turns the feature on without a second switch in the admin panel.
    enabled: Boolean(envKey) || enabledFallback,
    provider: preset.id as AiProviderId,
    baseUrl,
    model,
    visionModel,
    apiKey,
    retries: candidate.retries,
    fromEnv
  };
}

/**
 * The effective AI configuration: what is stored on the instance, with the AI_*
 * environment variables taking precedence.
 *
 * Environment first matches how every other credential in DVinyl is supplied
 * (DISCOGS_TOKEN, TMDB_API_KEY...), so a Docker-secrets install never has to touch the
 * admin panel, while everyone else configures it from the UI.
 *
 * Pure by design: it reads process.env and its argument, and touches no database, which
 * is what makes the precedence rules testable.
 */
export function resolveAiConfig(stored: StoredAiSettings | null | undefined): AiConfig {
  return resolveCandidate({
    provider: stored?.provider || '',
    baseUrl: stored?.baseUrl || '',
    model: stored?.model || '',
    visionModel: stored?.visionModel || '',
    apiKey: decryptSecret(stored?.apiKeyEncrypted || ''),
    retries: normalizeRetries(stored?.retries)
  }, stored?.enabled === true);
}

/** A saved model field that names a retired model, and the model to put in its place. */
export interface RetiredModelSwap {
  field: 'model' | 'visionModel';
  retired: string;
  replacement: string;
}

/**
 * The saved model fields that name a model their provider has retired, each with the model
 * that replaces it; empty when nothing needs moving. Judged on the provider the instance
 * actually runs on (AI_PROVIDER first, as everywhere else). Pure, like resolveAiConfig:
 * the boot pass in ./instance.ts writes what it returns.
 */
export function retiredModelSwaps(stored: StoredAiSettings | null | undefined): RetiredModelSwap[] {
  if (!stored) return [];
  const provider = resolveAiConfig(stored).provider;
  const swaps: RetiredModelSwap[] = [];
  for (const field of ['model', 'visionModel'] as const) {
    const retired = stored[field] || '';
    const replacement = replacementFor(provider, retired);
    if (replacement) swaps.push({ field, retired, replacement });
  }
  return swaps;
}

/**
 * The config a "Test connection" click should use: the panel's current, possibly-unsaved
 * fields, falling back field-by-field to what's actually stored (same "blank means
 * unchanged" convention the save endpoint uses for the API key) so testing works whether
 * or not the form has been saved yet. Always treated as enabled: testing is a question
 * about whether a provider/key/model combination works, independent of whether the
 * instance has the feature switched on.
 */
export function resolveTestConfig(
  input: { provider: string; baseUrl: string; model: string; visionModel: string; apiKey: string; retries?: unknown },
  stored: StoredAiSettings | null | undefined
): AiConfig {
  const provider = input.provider || stored?.provider || '';
  const config = resolveCandidate({
    provider,
    // Only the custom provider's base URL is ever a real user edit (see
    // normalizeStoredBaseUrl) - for every hosted preset this must resolve to the
    // preset's own URL, never a stale value left over from a different provider.
    baseUrl: normalizeStoredBaseUrl(provider, input.baseUrl),
    model: input.model || stored?.model || '',
    visionModel: input.visionModel || stored?.visionModel || '',
    apiKey: input.apiKey || decryptSecret(stored?.apiKeyEncrypted || ''),
    retries: normalizeRetries(input.retries ?? stored?.retries)
  }, true);

  // A key already held (stored, or from AI_API_KEY) only ever goes to the endpoint it was
  // configured for. Testing another one takes a key typed for it, else the test would
  // hand the instance's key to whatever URL was put in the form.
  if (config.baseUrl !== resolveAiConfig(stored).baseUrl) config.apiKey = input.apiKey;
  return config;
}

/**
 * Whether the stored key may stay once a save points the settings at `next`. The same
 * rule as resolveTestConfig: a held key only ever goes to the endpoint it was saved for,
 * so a save that moves the instance to another endpoint without typing a key for it drops
 * the old one rather than sending it to the new URL on the next call.
 */
export function storedKeyFollows(
  stored: StoredAiSettings | null | undefined,
  next: { provider: string; baseUrl: string }
): boolean {
  const moved: StoredAiSettings = {
    enabled: stored?.enabled === true,
    provider: next.provider,
    baseUrl: normalizeStoredBaseUrl(next.provider, next.baseUrl),
    model: stored?.model || '',
    visionModel: stored?.visionModel || '',
    apiKeyEncrypted: ''
  };
  return resolveAiConfig(moved).baseUrl === resolveAiConfig(stored).baseUrl;
}

/**
 * The base URL a save should actually persist. Only the custom provider has a
 * user-supplied endpoint; every hosted preset's URL is fixed by the provider choice
 * itself, so a value here would be persisted as an explicit override that shadows the
 * preset's own baseUrl on every future read, including after switching to a
 * different provider. This is why the panel's (hidden, unedited) base-URL field can
 * never be trusted as-is: what it holds after a GET is the *resolved* baseUrl, which
 * already has the current preset's default filled in, not the raw stored one.
 */
export function normalizeStoredBaseUrl(provider: string, baseUrl: string): string {
  return provider === 'custom' ? baseUrl.trim() : '';
}

/**
 * True when a request can actually be sent. A local endpoint (Ollama, LM Studio) needs no
 * key, so the key is only required of the hosted presets.
 */
export function isAiConfigured(config: AiConfig): boolean {
  if (!config.enabled) return false;
  if (!config.baseUrl || !config.model) return false;
  if (config.provider !== 'custom' && !config.apiKey) return false;
  return true;
}
