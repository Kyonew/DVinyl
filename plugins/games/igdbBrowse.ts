import { igdbRequest } from './igdbHelper';
import { IGDBProvider } from './igdb';
import { buildSortTitle } from '../../core/helpers';

/**
 * Browsing one platform's games on IGDB, a page at a time: what the "browse a console"
 * page of the games collection lists, so a shelf can be checked against everything that
 * came out for the machine.
 */

export type BrowseRegion = 'eu' | 'na' | 'jp' | 'all';
export type BrowseSort = 'popular' | 'az' | 'date';

export interface BrowseQuery {
  /** IGDB platform id, or null while no console has been picked. */
  platform: number | null;
  region: BrowseRegion;
  sort: BrowseSort;
  /** Part of a title, to narrow the list down. */
  q: string;
  /** Leave out the games already owned on this platform. */
  hideOwned: boolean;
  /** Leave out the games already on the collection's wishlist for this platform. */
  hideWished: boolean;
  page: number;
}

export const PAGE_SIZE = 48;

// Games proper: main games, standalone expansions, remakes, remasters, expanded games and
// ports. DLCs, bundles, mods, episodes, seasons, packs and updates are not boxes on a shelf.
const GAME_TYPES = [0, 4, 8, 9, 10, 11];

// IGDB's release regions. A worldwide release (8) is out in every one of them.
const REGIONS: Record<Exclude<BrowseRegion, 'all'>, number> = { eu: 1, na: 2, jp: 5 };
const WORLDWIDE = 8;

const SORTS: Record<BrowseSort, string> = {
  popular: 'total_rating_count desc',
  az: 'name asc',
  date: 'first_release_date desc'
};

const FIELDS = `fields name, cover.url, platforms.name, first_release_date,
  involved_companies.company.name, involved_companies.developer, involved_companies.publisher,
  release_dates.platform, release_dates.release_region;`;

const one = (value: unknown): string => (typeof value === 'string' ? value : '');
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly string[]).includes(one(value)) ? one(value) as T : fallback;

/** The page's address read into a browse. Anything unexpected falls back to the default. */
export function parseBrowseQuery(query: Record<string, unknown>): BrowseQuery {
  const platform = /^\d{1,9}$/.test(one(query.platform)) ? parseInt(one(query.platform), 10) : null;
  const page = /^\d{1,5}$/.test(one(query.page)) ? Math.max(1, parseInt(one(query.page), 10)) : 1;
  return {
    platform,
    region: pick(query.region, ['eu', 'na', 'jp', 'all'] as const, 'eu'),
    sort: pick(query.sort, ['popular', 'az', 'date'] as const, 'popular'),
    q: one(query.q).trim().slice(0, 100),
    hideOwned: one(query.hide_owned) === '1',
    hideWished: one(query.hide_wished) === '1',
    page
  };
}

// A string inside an APICalypse query: quotes and backslashes escaped, nothing else read.
const quoted = (value: string) => `"${value.replace(/[\\"]/g, '\\$&')}"`;

/**
 * The IGDB games of one platform whose name holds one of these titles, as typed or as its
 * sort title: the copies entered by hand have no IGDB id to leave out, so they are found by
 * name, then kept by idsMatchingTitles() only when the title is the very same.
 */
export function buildTitleLookup(platform: number, titles: string[]): string {
  const names = [...new Set(titles.flatMap(title => [title.trim(), buildSortTitle(title)]))].filter(Boolean);
  return `fields name; where platforms = (${Number(platform)}) & (${names.map(name => `name ~ *${quoted(name)}*`).join(' | ')}); limit 500;`;
}

/** The ids of the games found whose title reads as one of these, as the "Owned" badge reads it. */
export function idsMatchingTitles(found: { id: unknown; name?: string }[], titles: string[]): number[] {
  const keys = new Set(titles.map(title => buildSortTitle(title)).filter(Boolean));
  return found
    .filter(game => keys.has(buildSortTitle(game.name)))
    .map(game => parseInt(String(game.id), 10))
    .filter(id => Number.isInteger(id) && id > 0);
}

/**
 * Which of these games the list shows, its filters kept and its switches aside: the owned
 * games it leaves out by IGDB's own data (no release known in the region, say) are told
 * apart from those it shows.
 */
export function buildInListWhere(b: BrowseQuery, ids: number[]): string {
  const clean = [...new Set(ids)].filter(id => Number.isInteger(id) && id > 0);
  return buildGamesWhere({ ...b, hideOwned: false, hideWished: false }, [], []).replace(/;$/, ` & id = (${clean.join(',')});`);
}

/** How many of these games the list shows, null when IGDB could not say. */
export async function countInList(b: BrowseQuery, ids: number[]): Promise<number | null> {
  if (!b.platform || ids.length === 0) return 0;
  const found = await igdbRequest('games/count', buildInListWhere(b, ids));
  return typeof found?.count === 'number' ? found.count : null;
}

/** The IGDB ids of these titles on this platform, a few titles per request. */
export async function idsForTitles(platform: number, titles: string[]): Promise<number[]> {
  const ids = new Set<number>();
  for (let i = 0; i < titles.length; i += 20) {
    const chunk = titles.slice(i, i + 20);
    const found = await igdbRequest('games', buildTitleLookup(platform, chunk));
    for (const id of idsMatchingTitles(Array.isArray(found) ? found : [], chunk)) ids.add(id);
  }
  return [...ids];
}

/** The where clause of a browse. Every value in it is a number checked above or a quoted string. */
export function buildGamesWhere(b: BrowseQuery, ownedIds: number[], wishedIds: number[] = []): string {
  const platform = Number(b.platform);
  const parts = [`platforms = (${platform})`, `game_type = (${GAME_TYPES.join(',')})`];
  if (b.region !== 'all') {
    // IGDB cannot tie the two conditions to the same release date: a game out in Japan on
    // this platform and in Europe on another passes here, and releasedIn() drops it after.
    parts.push(`release_dates.platform = ${platform} & release_dates.release_region = (${REGIONS[b.region]},${WORLDWIDE})`);
  }
  if (b.q) parts.push(`name ~ *${quoted(b.q)}*`);
  // What each toggle leaves out, once each, whichever both name.
  const ids = [...new Set([...(b.hideOwned ? ownedIds : []), ...(b.hideWished ? wishedIds : [])])]
    .filter(id => Number.isInteger(id) && id > 0);
  if (ids.length > 0) parts.push(`id != (${ids.join(',')})`);
  return `where ${parts.join(' & ')};`;
}

export function buildGamesQuery(b: BrowseQuery, ownedIds: number[], wishedIds: number[] = []): string {
  return `${buildGamesWhere(b, ownedIds, wishedIds)} ${FIELDS} sort ${SORTS[b.sort]}; limit ${PAGE_SIZE}; offset ${(b.page - 1) * PAGE_SIZE};`;
}

/** Whether one of the game's releases on this very platform came out in the region. */
export function releasedIn(game: any, platform: number, region: BrowseRegion): boolean {
  if (region === 'all') return true;
  const dates: any[] = Array.isArray(game?.release_dates) ? game.release_dates : [];
  return dates.some(d => d && d.platform === platform && (d.release_region === REGIONS[region] || d.release_region === WORLDWIDE));
}

const fold = (value: unknown) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Whether a copy filed under this platform name is on the IGDB platform. */
export function onPlatform(itemPlatform: unknown, platform: { name: string; abbreviation?: string; alternative_name?: string }): boolean {
  const name = fold(itemPlatform);
  if (!name) return false;
  return [platform.name, platform.abbreviation, platform.alternative_name]
    .flatMap(v => String(v ?? '').split(','))
    .map(fold)
    .filter(Boolean)
    .includes(name);
}

const provider = new IGDBProvider();
const PLATFORM_FIELDS = 'fields name, abbreviation, alternative_name, slug, platform_logo.url;';

/** One page of a platform's games, as search results, and how many there are in all. */
export async function browseGames(b: BrowseQuery, ownedIds: number[], wishedIds: number[] = []): Promise<{ games: any[]; total: number }> {
  if (!b.platform) return { games: [], total: 0 };
  const [found, count] = await Promise.all([
    igdbRequest('games', buildGamesQuery(b, ownedIds, wishedIds)),
    igdbRequest('games/count', buildGamesWhere(b, ownedIds, wishedIds))
  ]);
  const games = (Array.isArray(found) ? found : [])
    .filter((g: any) => releasedIn(g, b.platform!, b.region))
    .map((g: any) => provider.formatIGDBResult(g))
    .filter(Boolean)
    .map((g: any) => ({ ...g, source: 'igdb' }));
  return { games, total: Number((count as any)?.count) || 0 };
}

const slugPattern = /^[a-z0-9-]{1,60}$/;

export async function platformsBySlugs(slugs: string[]): Promise<any[]> {
  const wanted = [...new Set(slugs.filter(s => slugPattern.test(s)))];
  if (wanted.length === 0) return [];
  const found = await igdbRequest('platforms', `where slug = (${wanted.map(quoted).join(',')}); ${PLATFORM_FIELDS} limit 50;`);
  return Array.isArray(found) ? found : [];
}

export async function searchPlatforms(name: string): Promise<any[]> {
  const q = name.trim().slice(0, 60);
  if (!q) return [];
  const found = await igdbRequest('platforms', `search ${quoted(q)}; ${PLATFORM_FIELDS} limit 12;`);
  return Array.isArray(found) ? found : [];
}

export async function platformById(id: number): Promise<any | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const found = await igdbRequest('platforms', `where id = ${id}; ${PLATFORM_FIELDS} limit 1;`);
  return Array.isArray(found) && found[0] ? found[0] : null;
}
