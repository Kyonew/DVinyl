import { db } from '../db';
import { eq } from '../db/query';
import { AiConfig } from './types';
import { resolveAiConfig, normalizeStoredBaseUrl, normalizeRetries, isAiConfigured, storedKeyFollows, retiredModelSwaps, StoredAiSettings } from './config';
import { encryptSecret } from './secret';

/**
 * The AI config as the running app sees it.
 *
 * Cached briefly for the same reason utils/instanceSettings.ts caches its document: this
 * is consulted on request paths (the barcode fallback sits in the middle of a search), and
 * re-reading a singleton for every lookup is a query nobody needs. The cache is dropped
 * outright whenever the settings are saved, so the admin panel never shows a stale state.
 */
const CACHE_TTL_MS = 30000;

let cached: { config: AiConfig; at: number } | null = null;

export function invalidateAiConfigCache(): void {
  cached = null;
}

/** The raw stored document, undecrypted key and all - for anything that needs to fall
 * back to it field-by-field (the test-connection route) rather than the fully-resolved
 * config. */
export async function getStoredAiSettings(): Promise<StoredAiSettings | null> {
  try {
    const doc: any = await db.instanceSettings.findOne(eq('key', 'instance'));
    return (doc?.ai as StoredAiSettings) || null;
  } catch (err: any) {
    // A database hiccup must not take a search page down with it: AI is an assist, and
    // an unresolved config simply reads as "not configured".
    console.error('[ERR] AI config read:', err.message);
    return null;
  }
}

export async function getAiConfig(): Promise<AiConfig> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.config;

  const stored = await getStoredAiSettings();
  const config = resolveAiConfig(stored);
  cached = { config, at: Date.now() };
  return config;
}

/** Whether a page should offer what needs the AI assist at all. */
export async function isAiReady(): Promise<boolean> {
  return isAiConfigured(await getAiConfig());
}

export interface AiSettingsInput {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  visionModel: string;
  /** Absent or empty leaves the stored key untouched; '__clear__' removes it. */
  apiKey?: string;
  /** Anything normalizeRetries accepts; absent means the default. */
  retries?: unknown;
}

export async function saveAiSettings(input: AiSettingsInput): Promise<void> {
  const stored = await getStoredAiSettings();

  // While AI_* variables are in charge the panel locks every field but the switch, and
  // the server holds to the same rule: otherwise a request could point an environment
  // key at an endpoint of its choosing. The retry count sends nothing anywhere new, so it
  // stays editable.
  if (resolveAiConfig(stored).fromEnv) {
    await db.instanceSettings.updateOne(eq('key', 'instance'), {
      set: { 'ai.enabled': input.enabled, 'ai.retries': normalizeRetries(input.retries) }
    }, { upsert: true });
    invalidateAiConfigCache();
    return;
  }

  const update: Record<string, any> = {
    'ai.enabled': input.enabled,
    'ai.provider': input.provider,
    'ai.baseUrl': normalizeStoredBaseUrl(input.provider, input.baseUrl),
    'ai.model': input.model.trim(),
    'ai.visionModel': input.visionModel.trim(),
    'ai.retries': normalizeRetries(input.retries)
  };

  // An untouched key field must not wipe the stored key: the panel never renders it back,
  // so an empty box means "unchanged", and clearing is an explicit act.
  if (input.apiKey === '__clear__') {
    update['ai.apiKeyEncrypted'] = '';
  } else if (input.apiKey) {
    update['ai.apiKeyEncrypted'] = encryptSecret(input.apiKey.trim());
  } else if (!storedKeyFollows(stored, input)) {
    update['ai.apiKeyEncrypted'] = '';
  }

  await db.instanceSettings.updateOne(eq('key', 'instance'), { set: update }, { upsert: true });
  invalidateAiConfigCache();
}

/**
 * Moves a saved model that its provider has retired to the model that replaces it (see
 * RETIRED_MODELS), so an instance set up on an older default keeps working after the
 * upgrade without a visit to the admin panel. Run at boot; a second run finds nothing left
 * to move. Only the two model ids are logged, both from that list.
 */
export async function replaceRetiredAiModels(): Promise<void> {
  const swaps = retiredModelSwaps(await getStoredAiSettings());
  if (swaps.length === 0) return;

  const set: Record<string, string> = {};
  for (const swap of swaps) set[`ai.${swap.field}`] = swap.replacement;
  await db.instanceSettings.updateOne(eq('key', 'instance'), { set });
  invalidateAiConfigCache();
  for (const swap of swaps) {
    console.log(`[MIGRATION] AI ${swap.field} ${swap.retired} is retired, replaced by ${swap.replacement}.`);
  }
}
