import {
  fetchScreenScraperMedia, fetchScreenScraperSystemMedia, regionPriorities, screenScraperGame,
  screenScraperSearch, screenScraperSystem, systemIdForPlatform, ScreenScraperCandidate, ScreenScraperSystem
} from './screenscraper';
import { storeItemImage } from '../../core/itemImageStorage';
import { db } from '../../core/db';
import { all, and, asc, blank, eq, filled, idOf, ne, notIn, or } from '../../core/db/query';
import { isMetadataLanguage } from '../../core/metadataLanguage';
import { hasScreenScraperMember, isScreenScraperConfigured, isScreenScraperQuotaSpent, screenScraperQuotaToday } from './screenscraper';
import { foldGeometry, formatGeometry, imageDimensions, pickMatch } from './box3d';

/**
 * Fetching the 3D box of one game or console from ScreenScraper (#272), for the box the
 * pages draw (box3d.ts). Runs on the server only: every ScreenScraper address carries
 * the developer password, so only the stored copies ever reach a page.
 */

type Image = { buffer: Buffer; contentType?: string } | null;

/** What fetching needs from ScreenScraper and the uploads: the real ones, or a test's fakes. */
export interface Box3dClient {
  systemId(platform: string): Promise<string>;
  system(systemId: string): Promise<ScreenScraperSystem | null>;
  search(title: string, systemId: string, language: string): Promise<ScreenScraperCandidate[]>;
  game(gameId: number): Promise<any | null>;
  media(systemId: string, gameId: string, media: string, maxWidth: number): Promise<Image>;
  systemMedia(systemId: string, media: string, maxWidth: number): Promise<Image>;
  store(buffer: Buffer): Promise<string>;
}

export const screenScraperClient: Box3dClient = {
  systemId: platform => systemIdForPlatform(platform),
  system: systemId => screenScraperSystem(systemId),
  search: (title, systemId, language) => screenScraperSearch(title, systemId, language),
  game: gameId => screenScraperGame(gameId),
  media: (systemId, gameId, media, maxWidth) => fetchScreenScraperMedia(systemId, gameId, media, maxWidth),
  systemMedia: (systemId, media, maxWidth) => fetchScreenScraperSystemMedia(systemId, media, maxWidth),
  store: buffer => storeItemImage(buffer)
};

// Wide enough to read the back of a box at full screen, small enough to stay well under
// the upload cap as a JPEG.
const TEXTURE_MAX_WIDTH = 1600;
// The copy a grid tile or a spine on the furniture shows: a page holds up to 200 of them.
const TEXTURE_SMALL_WIDTH = 480;
const RENDER_MAX_WIDTH = 600;
// The front and the spine are only asked for to measure them.
const MEASURE_MAX_WIDTH = 200;

/** Every field a lookup writes, so a new answer never leaves an old one's parts behind. */
function fields(source: string, parts: { texture?: string; thumb?: string; geometry?: string; region?: string; ssId?: number } = {}) {
  return {
    box3d_source: source,
    box3d_texture: parts.texture || '',
    box3d_thumb: parts.thumb || '',
    box3d_geometry: parts.geometry || '',
    box3d_region: parts.region || '',
    ...(parts.ssId ? { screenscraper_id: parts.ssId } : {})
  };
}

/**
 * The game's media of one type, as `type(region)`, best first: the preferred region, then
 * the reader's order, then whatever else there is. ScreenScraper lists regions it has no
 * picture for, so the caller tries them in turn.
 */
function mediaChoices(medias: any[], type: string, regions: string[], prefer?: string): { name: string; region: string }[] {
  const ofType = medias.filter(m => m && m.type === type);
  const order = [...(prefer ? [prefer] : []), ...regions];
  const rank = (m: any) => {
    const at = order.indexOf(m.region);
    return at < 0 ? order.length : at;
  };
  const seen = new Set<string>();
  return [...ofType].sort((a, b) => rank(a) - rank(b))
    .map(m => ({ name: m.region ? `${m.type}(${m.region})` : m.type, region: m.region || '' }))
    .filter(c => !seen.has(c.name) && seen.add(c.name));
}

/** The first of the choices ScreenScraper really has a picture for. */
async function firstImage(
  choices: { name: string; region: string }[],
  fetch: (name: string) => Promise<Image>
): Promise<{ image: NonNullable<Image>; name: string; region: string } | null> {
  for (const choice of choices) {
    const image = await fetch(choice.name);
    if (image) return { image, name: choice.name, region: choice.region };
  }
  return null;
}

/** The 3D box of a game already identified on ScreenScraper. */
export async function fetchBox3dFor(
  item: any,
  ssGameId: number,
  language: string,
  client: Box3dClient = screenScraperClient
): Promise<Record<string, any>> {
  const game = await client.game(ssGameId);
  const systemId = String(game?.systeme?.id ?? game?.systemeid ?? '');
  const medias: any[] = Array.isArray(game?.medias) ? game.medias : [];
  if (!game || !/^\d+$/.test(systemId)) return fields('generated');
  const regions = regionPriorities(language);
  const gameId = String(ssGameId);
  const get = (maxWidth: number) => (name: string) => client.media(systemId, gameId, name, maxWidth);

  const print = await firstImage(mediaChoices(medias, 'box-texture', regions), get(TEXTURE_MAX_WIDTH));
  if (print) {
    const front = await firstImage(mediaChoices(medias, 'box-2D', regions, print.region), get(MEASURE_MAX_WIDTH));
    const side = await firstImage(mediaChoices(medias, 'box-2D-side', regions, print.region), get(MEASURE_MAX_WIDTH));
    const sizes = [print, front, side].map(found => (found ? imageDimensions(found.image.buffer) : null));
    const geometry = sizes.every(Boolean) ? foldGeometry(sizes[0]!, sizes[1]!, sizes[2]!) : null;
    if (geometry) {
      const stored = await client.store(print.image.buffer);
      const small = await client.media(systemId, gameId, print.name, TEXTURE_SMALL_WIDTH);
      const thumb = small ? await client.store(small.buffer) : '';
      return fields('texture', { texture: stored, thumb, geometry: formatGeometry(geometry), region: print.region, ssId: ssGameId });
    }
  }

  // A print that does not fold, or none: the box ScreenScraper already drew, still.
  const render = await firstImage(mediaChoices(medias, 'box-3D', regions, print?.region), get(RENDER_MAX_WIDTH));
  if (render) {
    const stored = await client.store(render.image.buffer);
    return fields('render', { texture: stored, region: render.region, ssId: ssGameId });
  }
  return fields('generated', { ssId: ssGameId });
}

/** A console: its system's own box, the same for every model of it. */
async function fetchConsoleBox(item: any, language: string, client: Box3dClient): Promise<Record<string, any>> {
  const systemId = (await client.systemId(String(item.title || ''))) || (await client.systemId(String(item.platform || '')));
  const system = systemId ? await client.system(systemId) : null;
  const boxes = system?.consoleBoxes || [];
  if (boxes.length === 0) return fields('generated');
  const regionOf = (name: string) => (name.match(/\(([a-z]+)\)$/) || [])[1] || '';
  const choices = mediaChoices(boxes.map(name => ({ type: 'BoitierConsole3D', region: regionOf(name) || undefined })), 'BoitierConsole3D', regionPriorities(language));
  const found = await firstImage(choices, name => client.systemMedia(systemId, name, RENDER_MAX_WIDTH));
  if (!found) return fields('generated');
  return fields('render', { texture: await client.store(found.image.buffer), region: found.region });
}

/**
 * Looks a game or a console up on ScreenScraper and returns the fields to write.
 * Throws what ScreenScraper refuses with (quota, threads, credentials): whoever runs
 * the lookup decides whether that is worth another try later.
 */
export async function fetchBox3d(
  item: any,
  language: string,
  client: Box3dClient = screenScraperClient
): Promise<Record<string, any>> {
  if (item?.item_kind === 'console') return fetchConsoleBox(item, language, client);

  const systemId = await client.systemId(String(item?.platform || ''));
  if (!systemId || !item?.title) return fields('generated');
  const results = await client.search(String(item.title), systemId, language);
  const year = parseInt(String(item.year || ''), 10);
  const match = pickMatch(results, String(item.title), Number.isFinite(year) ? year : undefined);
  if (!match) return fields('generated');
  return fetchBox3dFor(item, match, language, client);
}

// ---------------------------------------------------------------------------------------
// The background lookup: every game and console nobody has looked up yet, a few at a
// time, in the order they came in. Games already in a collection when this arrived are
// found the same way as the ones added later.

const SWEEP_BATCH = 5;
const SWEEP_EVERY_MS = 60 * 1000;
const SWEEP_FIRST_AFTER_MS = 30 * 1000;

/** True for an item the lookup should take: a physical game with a platform, or a console, never looked up. */
export function isBox3dCandidate(item: any): boolean {
  if (!item || String(item.box3d_source || '') !== '') return false;
  if (String(item.format || '').toLowerCase() === 'digital') return false;
  const kind = item.item_kind || 'game';
  if (kind === 'console') return !!String(item.title || '').trim();
  return kind === 'game' && !!String(item.title || '').trim() && !!String(item.platform || '').trim();
}

export interface Box3dSweepDeps {
  /** The collections whose owner turned the 3D boxes off, or the games module itself. */
  disabledCollections(): Promise<any[]>;
  /** Up to `limit` items not yet looked up, oldest first, outside those collections. */
  pending(limit: number, excludeCollections: any[]): Promise<any[]>;
  /** The language the item's sources are read in: its collection's choice, else its owner's. */
  languageOf(item: any): Promise<string>;
  fetch(item: any, language: string): Promise<Record<string, any>>;
  save(item: any, fields: Record<string, any>): Promise<void>;
  /** How many passes in a row each item's lookup failed, by id. Kept between passes. */
  failures?: Map<string, number>;
}

// A lookup that fails while others succeed is that item's own problem: after this many
// passes it gets the box built on its cover. "Try again" on its page asks again.
const ITEM_FAILURES_BEFORE_GENERATED = 3;
const sweepFailures = new Map<string, number>();

/**
 * One pass. Stops at the first refusal for quota or threads, leaving the rest for later.
 * When every lookup of the pass fails, ScreenScraper itself is out (closed, down,
 * credentials refused): nothing is written, so an outage never costs a box.
 */
export async function box3dSweepOnce(
  deps: Box3dSweepDeps
): Promise<{ done: number; stoppedOnQuota: boolean; unavailable: boolean }> {
  const failures = deps.failures || sweepFailures;
  const disabled = await deps.disabledCollections();
  const items = (await deps.pending(SWEEP_BATCH * 4, disabled)).filter(isBox3dCandidate).slice(0, SWEEP_BATCH);
  let done = 0;
  let succeeded = 0;
  const failed: any[] = [];
  for (const item of items) {
    let result: Record<string, any>;
    try {
      result = await deps.fetch(item, await deps.languageOf(item));
    } catch (err: any) {
      // Not today: the quota is spent or the threads are busy. Tried again on a later pass.
      if (err?.status === 429 || err?.status === 430) return { done, stoppedOnQuota: true, unavailable: false };
      console.error('[BOX3D] Lookup failed:', err?.message || err);
      failed.push(item);
      continue;
    }
    succeeded += 1;
    failures.delete(failureKey(item));
    await deps.save(item, result);
    done += 1;
  }
  if (failed.length && succeeded === 0) return { done, stoppedOnQuota: false, unavailable: true };
  // Others went through: these failures are the items' own.
  for (const item of failed) {
    const key = failureKey(item);
    const count = (failures.get(key) || 0) + 1;
    if (count < ITEM_FAILURES_BEFORE_GENERATED) { failures.set(key, count); continue; }
    failures.delete(key);
    await deps.save(item, { box3d_source: 'generated' });
    done += 1;
  }
  return { done, stoppedOnQuota: false, unavailable: false };
}

function failureKey(item: any): string {
  return String(item?._id ?? item?.title ?? '');
}

/**
 * The items a pass asks the store for: the candidates (isBox3dCandidate), as far as a
 * query can tell. A wish with no platform yet is left out here, not after the query:
 * otherwise enough of them, oldest first, would fill every batch and stall the rest.
 */
export function box3dPendingFilter(excludeCollections: any[]) {
  return and(
    eq('kind', 'Game'),
    blank('box3d_source'),
    ne('format', 'digital'),
    filled('title'),
    or(eq('item_kind', 'console'), and(ne('item_kind', 'accessory'), filled('platform'))),
    excludeCollections.length ? notIn('collection', excludeCollections.map(idOf)) : null
  );
}

/** The store behind a pass, for the scheduler. */
export const box3dStore: Box3dSweepDeps = {
  disabledCollections: async () => {
    const every = await db.settings.find(all(), { fields: ['collection', 'pluginSettings', 'modules'] });
    // A collection with the games module off shows no game: its boxes would only spend
    // the quota. One that never saved a module choice keeps its defaults, and is looked at.
    const modulesOff = (s: any) => s.modules && typeof s.modules === 'object' && s.modules.games !== true;
    return (every as any[])
      .filter(s => s.collection && (s.pluginSettings?.games?.box3d === false || modulesOff(s)))
      .map(s => s.collection);
  },
  pending: (limit, excludeCollections) => db.items.find(box3dPendingFilter(excludeCollections), { sort: [asc('added_at')], limit }),
  languageOf: async item => {
    const settings: any = item.collection ? await db.settings.findOne(eq('collection', idOf(item.collection)), { fields: ['metadataLanguage'] }) : null;
    if (isMetadataLanguage(settings?.metadataLanguage)) return settings.metadataLanguage;
    const owner: any = item.owner ? await db.users.findById(idOf(item.owner)) : null;
    return typeof owner?.language === 'string' && owner.language ? owner.language : 'en';
  },
  fetch: (item, language) => fetchBox3d(item, language),
  save: async (item, fields) => {
    await db.items.updateOne(eq('_id', idOf(item._id)), { set: fields }, { kind: 'Game' } as any);
  }
};

// The share of a day's requests the background lookup may use: the rest stays for the
// user's own searches and imports.
const SWEEP_QUOTA_SHARE = 0.7;

/**
 * Whether a pass may ask ScreenScraper now. Only on the user's own member account: the
 * bundled developer pair alone would have every instance scraping under one name.
 */
export function box3dSweepMayRun(state: { configured: boolean; member: boolean; spent: boolean; used: number; max: number }): boolean {
  if (!state.configured || !state.member || state.spent) return false;
  return !(state.max > 0 && state.used >= state.max * SWEEP_QUOTA_SHARE);
}

function sweepState() {
  return {
    configured: isScreenScraperConfigured(),
    member: hasScreenScraperMember(),
    spent: isScreenScraperQuotaSpent(),
    ...screenScraperQuotaToday()
  };
}

let sweeping = false;
// After an outage, the passes wait this long before asking ScreenScraper again.
const SWEEP_PAUSE_AFTER_OUTAGE_MS = 15 * 60 * 1000;
let pausedUntil = 0;

/** Runs a pass now unless one is going, the quota is spent or ScreenScraper is not set up. */
export async function runBox3dSweep(deps: Box3dSweepDeps = box3dStore): Promise<void> {
  if (sweeping || Date.now() < pausedUntil || !box3dSweepMayRun(sweepState())) return;
  sweeping = true;
  try {
    const pass = await box3dSweepOnce(deps);
    if (pass.unavailable) pausedUntil = Date.now() + SWEEP_PAUSE_AFTER_OUTAGE_MS;
  } catch (err: any) {
    console.error('[BOX3D] Pass failed:', err?.message || err);
  } finally {
    sweeping = false;
  }
}

/** Half a minute after boot, then every minute, on a member account only. Never holds the process open. */
export function startBox3dSweep(): void {
  if (!isScreenScraperConfigured() || !hasScreenScraperMember()) return;
  setTimeout(() => { void runBox3dSweep(); }, SWEEP_FIRST_AFTER_MS).unref?.();
  setInterval(() => { void runBox3dSweep(); }, SWEEP_EVERY_MS).unref?.();
}
