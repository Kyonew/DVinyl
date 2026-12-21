import { PluginDefinition } from '../../core/types';
import { sourceFromProvider, imageSourceFrom } from '../../core/sources';
import { IGDBProvider } from './igdb';
import { IGDBPlatformsProvider } from './igdbPlatforms';
import {
  ScreenScraperProvider, screenScraperMediaRoute, screenScraperSystemsRoute, SCREENSCRAPER_LOOKUP_TIMEOUT_MS
} from './screenscraper';
import { gamesImporters } from './importers';
import { isCartridgePlatform } from './gameMedia';
import { escapeRegExp, fetchJson } from '../../core/helpers';
import { igdbRequest } from './igdbHelper';
import { browseAddedRoute, browseRoute } from './browseRoute';
import { box3dView, parseGeometry, withBox } from './box3d';
import { boxFor } from './caseSizes';
import { box3dCandidatesRoute, box3dChooseRoute } from './box3dRoutes';
import { startBox3dSweep } from './box3dFetch';
import { db } from '../../core/db';
import { and, ci, eq, idOf, missing, ne, or, textOrUnset, Filter } from '../../core/db/query';
import { withRegion } from '../../core/metadataLanguage';

const igdbProvider = new IGDBProvider();

// The database this plugin has always searched. The migration attributes every item
// saved before sources existed to this id, so it must never change.
const igdb = sourceFromProvider(igdbProvider, {
  id: 'igdb',
  requiredEnvKeys: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
  itemUrl: (id: string) => `https://www.igdb.com/games/${id}`,
  // Covers, artworks and screenshots: what IGDB holds of a game beyond its box.
  async searchImages(query: string): Promise<string[]> {
    const results = await igdbRequest('games',
      `search "${query.replace(/[\\"]/g, '\\$&')}";
      fields cover.url, artworks.url, screenshots.url;
      limit 5;`
    );

    const urls: string[] = [];
    results.forEach((g: any) => {
      if (g.cover && g.cover.url) urls.push(g.cover.url);
      if (g.artworks) g.artworks.forEach((a: any) => urls.push(a.url));
      if (g.screenshots) g.screenshots.forEach((sc: any) => urls.push(sc.url));
    });

    return urls.map((u) => {
      let r = u.replace('t_thumb', 't_cover_big');
      if (r.startsWith('//')) r = 'https:' + r;
      return r;
    });
  }
});

// Consoles, the hardware a game runs on (#195). Its own source, so the add page offers
// it beside the games once IGDB is configured, and an item it filled in refreshes from
// it. Its ids are IGDB's platform ids, never stored where a game keeps its own.
const igdbConsoles = sourceFromProvider(new IGDBPlatformsProvider(), {
  id: 'igdb_consoles',
  requiredEnvKeys: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
  legacyIdField: null
});

// What one entry of the collection is. Everything else on the form follows it: a game has
// a developer, a publisher and a play status, hardware a manufacturer.
const GAME_ONLY = { field: 'item_kind', values: ['game', ''] };
const HARDWARE_ONLY = { field: 'item_kind', values: ['console', 'accessory'] };
const isHardware = (item: any) => item?.item_kind === 'console' || item?.item_kind === 'accessory';
// The stats leave consoles out (getStats), so the items their widgets open do too.
const GAME_LINK = { item_kind: 'game' };

// The retro side of the catalogue: MS-DOS, arcade and the 8 and 16-bit consoles, which
// ScreenScraper documents far better than IGDB. Second in line, so IGDB stays the default
// and the add page offers the choice once both are configured. Only the developer pair is
// required; the member account in SCREENSCRAPER_USER / SCREENSCRAPER_PASSWORD is what
// raises the daily quota (see screenscraper.ts).
const screenscraper = sourceFromProvider(new ScreenScraperProvider(), {
  id: 'screenscraper',
  requiredEnvKeys: ['SCREENSCRAPER_DEV_ID', 'SCREENSCRAPER_DEV_PASSWORD'],
  // A search across every system takes close to a minute, one in a known system a few
  // seconds: an import waits long enough for either, and says so beforehand.
  lookupTimeoutMs: SCREENSCRAPER_LOOKUP_TIMEOUT_MS,
  importNote: 'admin.csv_import.screenscraper_note',
  itemUrl: (id: string) => `https://www.screenscraper.fr/gameinfos.php?gameid=${encodeURIComponent(id)}`
});

// A game's box art is often on TMDB, which knows the film adaptations and the covers
// that came with them. Declared with its key so it drops out of the picker by itself
// when the instance has no TMDB credentials, instead of being skipped by a test inside
// someone else's function.
const tmdbImages = imageSourceFrom({
  id: 'tmdb',
  name: 'TMDB',
  requiredEnvKeys: ['TMDB_API_KEY'],
  async searchImages(query: string, options?: { language?: string }): Promise<string[]> {
    const tmdbLang = withRegion(options?.language);
    // Same rule as the Movies plugin: TMDB_API_KEY may hold the short API key or the
    // Read Access Token, a JWT that only works as a bearer header. Kept here rather than
    // imported from that plugin, so this one still loads on an instance without it.
    const credential = (process.env.TMDB_API_KEY || '').trim();
    const isToken = credential.split('.').length === 3;
    const url = new URL('https://api.themoviedb.org/3/search/multi');
    url.searchParams.set('query', query);
    url.searchParams.set('language', tmdbLang);
    if (!isToken) url.searchParams.set('api_key', credential);
    const data = await fetchJson(url.toString(), {
      headers: {
        'User-Agent': 'DVinylApp/2.0',
        ...(isToken ? { Authorization: `Bearer ${credential}` } : {})
      },
      signal: AbortSignal.timeout(10000)
    });
    return (data.results || [])
      .filter((item: any) => item.poster_path)
      .map((item: any) => `https://image.tmdb.org/t/p/w500${item.poster_path}`);
  }
});

// The App Store icon of a game that also shipped on mobile. Last of the three, as it has
// always been: it answers for the fewest titles.
const itunesSoftware = imageSourceFrom({
  id: 'itunes',
  name: 'iTunes',
  async searchImages(query: string): Promise<string[]> {
    const data = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=software&limit=5`,
      { headers: { 'User-Agent': 'DVinylApp/2.0' }, signal: AbortSignal.timeout(10000) }
    );
    return (data.results || [])
      .filter((item: any) => item.artworkUrl100)
      .map((item: any) => item.artworkUrl100.replace('100x100bb', '512x512bb'));
  }
});

// The formats that come in the platform's usual case. The others' sizes are anyone's guess.
const CASED_FORMATS = new Set(['physical', 'steelbook']);

export const gamesPlugin: PluginDefinition = {
  id: 'games',
  kind: 'Game',
  label: 'media.games',
  i18nKey: 'game',
  order: 40,
  externalIdField: 'igdb_id',
  creatorSearchFields: ['publisher'],
  summaryField: { label: 'confirm_game.publisher_label', field: 'publisher' },
  externalLink(item: any) {
    if (item.igdb_platform_slug) return { label: 'IGDB', url: `https://www.igdb.com/platforms/${encodeURIComponent(item.igdb_platform_slug)}` };
    return item.igdb_id ? { label: 'IGDB', url: `https://www.igdb.com/games/${item.igdb_id}` } : null;
  },
  icon: 'gamepad',
  routePrefix: '/game',
  collectionType: 'games',
  creatorField: 'developer',
  // What a retro collector looks for to complete a copy, by kind of item
  // (core/copyCondition.ts): a loose cartridge, then its box, then its manual.
  conditionKindField: 'item_kind',
  conditionParts: [
    { id: 'game', label: 'condition.part_game', icon: 'disc', kinds: ['game'] },
    { id: 'box', label: 'condition.part_box', icon: 'case', kinds: ['game'] },
    { id: 'manual', label: 'condition.part_manual', icon: 'manual', kinds: ['game'] },
    { id: 'console', label: 'condition.part_console', icon: 'console', kinds: ['console'] },
    { id: 'cables', label: 'condition.part_cables', icon: 'cables', kinds: ['console'] },
    { id: 'controllers', label: 'condition.part_controllers', icon: 'controllers', kinds: ['console'] },
    { id: 'accessories', label: 'condition.part_accessories', icon: 'accessories', kinds: ['console'] },
    { id: 'item', label: 'condition.part_item', icon: 'accessories', kinds: ['accessory'] },
    { id: 'packaging', label: 'condition.part_packaging', icon: 'packaging' }
  ],
  // A cartridge comes in a carton box, a disc in a plastic case.
  conditionIcon(partId: string, item: any): string | undefined {
    if (partId !== 'game' && partId !== 'box') return undefined;
    const cartridge = isCartridgePlatform(item?.platform);
    return partId === 'game' ? (cartridge ? 'cartridge' : 'disc') : (cartridge ? 'box' : 'case');
  },
  extraSearchFields: ['platform', 'publisher', 'manufacturer', 'serial_number'],
  supportsBarcodeSearch: true,
  barcodeNoiseTerms: ['Nintendo', 'PlayStation', 'Xbox', 'PS2', 'PS3', 'PS4', 'PS5', 'Switch', 'Wii U', 'Wii', 'Series X', 'Series S', 'One'],
  sources: [igdb, igdbConsoles, screenscraper, tmdbImages, itunesSoftware],
  // Games and hardware share the collection, one click apart.
  defaultFilters: ['item_kind'],
  // Relays ScreenScraper thumbnails to the add page, since their own addresses carry the
  // instance's credentials and must never reach a browser, and lists its systems for the
  // search form.
  apiRoutes: [
    { method: 'get', path: '/api/games/screenscraper/media', requireEditor: true, handler: screenScraperMediaRoute },
    { method: 'get', path: '/api/games/screenscraper/systems', requireEditor: true, handler: screenScraperSystemsRoute },
    // One console's games on IGDB, against what the collection holds. A page, not an API:
    // the core mounts plugin routes as they are declared.
    { method: 'get', path: '/browse-games', requireEditor: true, handler: (req: any, res: any) => browseRoute(gamesPlugin)(req, res) },
    // What a card shows after a quick add made without leaving the list.
    { method: 'get', path: '/browse-games/added', requireEditor: true, handler: (req: any, res: any) => browseAddedRoute(gamesPlugin)(req, res) },
    // "Choisir une autre jaquette" on a game's page (#272).
    { method: 'get', path: '/api/games/box3d/:id/candidates', requireEditor: true, handler: box3dCandidatesRoute() },
    { method: 'post', path: '/api/games/box3d/:id', requireEditor: true, handler: box3dChooseRoute() }
  ],
  // The system to search ScreenScraper in, which the form offers while it is the source
  // picked. IGDB ignores it.
  searchFormPartial: 'search-form',
  searchFormFields: ['platform'],
  // An imported row's platform, so ScreenScraper can look in that system alone. The
  // schema's own default says nothing about the game and is left out.
  enrichSearchOptions(data: Record<string, any>) {
    const platform = typeof data.platform === 'string' ? data.platform.trim() : '';
    return platform && platform !== 'other' ? { platform } : {};
  },
  imageSearchType: 'game',
  duplicateCheckFields: ['platform', 'region', 'format'],
  aspectRatioClass: 'aspect-[2/3]',

  suggestionFields: ['platform'],
  // On the confirm page IGDB has just told us which platforms this game exists on, so
  // those come first-hand. Anywhere else the collection's own values are all we have.
  suggestionsFor(field: string, item: any): string[] {
    if (field !== 'platform' || !Array.isArray(item?.platforms)) return [];
    return item.platforms.map((p: any) => (typeof p === 'string' ? p : p?.name)).filter(Boolean);
  },
  importers: gamesImporters,
  partialsPath: 'plugins/games/partials',
  // The 3D boxes (#272): a game ScreenScraper has the print of, or one built on its cover.
  customCover(item: any, pluginSettings: Record<string, any>) {
    const view = box3dView(item, pluginSettings?.box3d !== false);
    return view.mode === 'flat' ? null : withBox(item, view);
  },
  // On the furniture: the real spine, cut out of the print, or one made from the cover.
  spineArt(item: any, pluginSettings: Record<string, any>) {
    const view = box3dView(item, pluginSettings?.box3d !== false);
    // A big edition's print is the plain case's inside it: its spine would be stretched.
    if (view.mode === 'texture' && CASED_FORMATS.has(String(item.format || 'physical'))) {
      const g = view.geometry;
      const box = boxFor(item, g);
      return {
        url: view.small || view.url, mode: 'strip' as const, x: g.width - g.front - g.spine, w: g.spine, textureW: g.width, textureH: g.height,
        paper: { top: box.paper.top / box.height, height: box.paper.height / box.height, around: box.color }
      };
    }
    if (view.mode === 'flat') return null;
    const cover = String(item.cover_image || '').trim();
    return cover && cover !== '/ressources/logo.png' ? { url: cover, mode: 'cover' as const } : null;
  },
  gridCoverPartial: 'box3d-grid.ejs',
  detailCoverPartial: 'box3d-detail.ejs',
  stylesheets: ['/styles/box3d.css'],
  // The lookup of the 3D boxes, a few games at a time (box3dFetch.ts).
  start: startBox3dSweep,
  settings: [
    { key: 'box3d', label: 'box3d.setting', type: 'boolean', default: true, description: 'box3d.setting_hint' }
  ],
  detailZones: [
    { id: 'badge', partial: 'game-status.ejs' },
    { id: 'sidebar', partial: 'status-blocks.ejs' },
    { id: 'sidebar', partial: 'completion-times.ejs' },
    { id: 'sidebar', partial: 'box3d-choose.ejs' }
  ],

  fastAddOptions: [
    { value: 'game', label: 'media.games', icon: 'fa-gamepad', color: 'peer-checked:bg-emerald-600', url: '/add-games' }
  ],


  navbarShortcuts: [
    { id: 'games', label: 'media.games', url: '/collection?type=games' },
    { id: 'game_physical', label: 'media.physical', url: '/collection?type=games&format=physical' },
    { id: 'game_collector', label: 'media.collector', url: '/collection?type=games&format=collector' },
    { id: 'game_limited', label: 'media.limited', url: '/collection?type=games&format=limited' },
    { id: 'game_steelbook', label: 'media.steelbook', url: '/collection?type=games&format=steelbook' },
    { id: 'game_digital', label: 'media.digital', url: '/collection?type=games&format=digital' }
  ],

  statsWidgets: [
    { id: 'game_total', label: 'stats.games_total_label', icon: 'fa-gamepad', color: 'bg-emerald-100 dark:bg-emerald-900/30', text: 'text-emerald-600', kind: 'count', link: { where: GAME_LINK } },
    { id: 'game_physical', label: 'media.physical', icon: 'fa-box', color: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-600', kind: 'count', link: { format: 'physical', where: GAME_LINK } },
    { id: 'game_collector', label: 'media.collector', icon: 'fa-gem', color: 'bg-amber-100 dark:bg-amber-900/30', text: 'text-amber-600', kind: 'count', link: { format: 'collector', where: GAME_LINK } },
    { id: 'game_limited', label: 'media.limited', icon: 'fa-star', color: 'bg-purple-100 dark:bg-purple-900/30', text: 'text-purple-600', kind: 'count', link: { format: 'limited', where: GAME_LINK } },
    { id: 'game_steelbook', label: 'media.steelbook', icon: 'fa-shield', color: 'bg-sky-100 dark:bg-sky-900/30', text: 'text-sky-600', kind: 'count', link: { format: 'steelbook', where: GAME_LINK } },
    { id: 'game_digital', label: 'media.digital', icon: 'fa-cloud', color: 'bg-cyan-100 dark:bg-cyan-900/30', text: 'text-cyan-600', kind: 'count', link: { format: 'digital', where: GAME_LINK } },
    { id: 'game_developer', label: 'stats.top_developer_label', icon: 'fa-code', color: 'bg-emerald-100 dark:bg-emerald-500/20', kind: 'top', link: { field: 'developer', where: GAME_LINK } },
    { id: 'game_publisher', label: 'stats.top_game_publisher_label', icon: 'fa-building-columns', color: 'bg-teal-100 dark:bg-teal-500/20', kind: 'top', link: { field: 'publisher', where: GAME_LINK } },
    { id: 'game_platform', label: 'stats.top_platform_label', icon: 'fa-tv', color: 'bg-indigo-100 dark:bg-indigo-500/20', kind: 'top', link: { field: 'platform', where: GAME_LINK } }
  ],

  defaultCardFields: ['developer'],

  storedFields: {
    item_kind: { type: 'text', values: ['game', 'console', 'accessory'], default: 'game' },
    manufacturer: { type: 'text', default: '' },
    serial_number: { type: 'text', default: '' },
    igdb_platform_slug: { type: 'text' },
    developer: { type: 'text', default: '' },
    publisher: { type: 'text', default: '' },
    platform: { type: 'text', default: 'other' },
    igdb_id: { type: 'number' },
    region: { type: 'text', default: '' },
    format: { type: 'text', values: ['physical', 'collector', 'limited', 'steelbook', 'digital'], default: 'physical' },
    playStatus: { type: 'text', values: ['to_play', 'playing', 'played'], default: 'to_play' },
    user_rating: { type: 'number', min: 0, max: 5, default: 0 },
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] },
    styles: { type: 'texts', default: [] },
    description: { type: 'text', default: '' },
    // Estimated hours to beat, from IGDB's own time-to-beat data. Absent (not 0) for a
    // game nobody has timed yet, or one added before this existed.
    completionHastily: { type: 'number' },
    completionNormally: { type: 'number' },
    completionCompletely: { type: 'number' },
    // The 3D box (#272, box3d.ts): ScreenScraper's print of the whole box, how it folds,
    // and where it came from. Written by the background lookup, never by the forms.
    box3d_texture: { type: 'text', systemOnly: true, image: true },
    box3d_thumb: { type: 'text', systemOnly: true, image: true },
    box3d_geometry: { type: 'text', systemOnly: true },
    box3d_source: { type: 'text', systemOnly: true },
    box3d_region: { type: 'text', systemOnly: true },
    screenscraper_id: { type: 'number', systemOnly: true }
  },

  formats: [
    { value: 'physical', label: 'media.physical', color: 'bg-emerald-600/90' },
    { value: 'collector', label: 'media.collector', color: 'bg-amber-600/90' },
    { value: 'limited', label: 'media.limited', color: 'bg-purple-600/90' },
    { value: 'steelbook', label: 'media.steelbook', color: 'bg-sky-600/90' },
    { value: 'digital', label: 'media.digital', color: 'bg-cyan-600/90' }
  ],

  // The standard disc-console case, which every format here shares; the collector and
  // limited editions are boxes rather than cases, so they get the room they take.
  spineSize: {
    physical: { thickness: 14, height: 170, shape: 'case' },
    collector: { thickness: 60, height: 200, shape: 'box' },
    limited: { thickness: 30, height: 180, shape: 'box' },
    steelbook: { thickness: 15, height: 170, shape: 'case' },
    digital: { thickness: 5, height: 170 }
  },

  // A game whose real spine is shown takes the room of its platform's own case. The others
  // keep the width their name needs to be read, the true one being a few pixels next to
  // records. A console stands in its carton: as wide as one, as tall as the shelf allows.
  spineSizeFor(item: any, pluginSettings: Record<string, any>) {
    if (pluginSettings?.box3d === false) return null;
    if (item.item_kind === 'console') return { thickness: 100, height: 200, shape: 'box' as const };
    if (gamesPlugin.spineArt!(item, pluginSettings)?.mode !== 'strip') return null;
    const box = boxFor(item, parseGeometry(item.box3d_geometry));
    return { thickness: box.depth, height: box.height, shape: box.shape, ...(box.round > 0 ? { round: true } : {}) };
  },

  formFields: [
    {
      name: 'title',
      label: 'confirm_game.field_title',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'developer',
      label: 'confirm_game.field_developer',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      showWhen: GAME_ONLY
    },
    {
      name: 'publisher',
      label: 'confirm_game.field_publisher',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      showWhen: GAME_ONLY
    },
    {
      name: 'year',
      label: 'confirm_game.field_year',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.year'
    },
    {
      name: 'item_kind',
      label: 'confirm_game.field_item_kind',
      type: 'select',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      options: [
        { value: 'game', label: 'confirm_game.kind_game' },
        { value: 'console', label: 'confirm_game.kind_console' },
        { value: 'accessory', label: 'confirm_game.kind_accessory' }
      ]
    },
    {
      name: 'manufacturer',
      label: 'confirm_game.field_manufacturer',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'Sony, Nintendo, Sega...',
      showWhen: HARDWARE_ONLY
    },
    {
      name: 'platform',
      label: 'confirm_game.field_platform',
      // Free text rather than a select: consoles keep being released, and IGDB knows far
      // more of them than any list shipped here would. The input suggests the platforms
      // IGDB lists for this game plus those already used in the collection.
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      placeholder: 'confirm_game.field_platform'
    },
    {
      name: 'region',
      label: 'confirm_game.field_region',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_game.region_placeholder'
    },
    {
      name: 'format',
      label: 'confirm_game.field_format',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      options: [
        { value: 'physical', label: 'media.physical' },
        { value: 'collector', label: 'media.collector' },
        { value: 'limited', label: 'media.limited' },
        { value: 'steelbook', label: 'media.steelbook' },
        { value: 'digital', label: 'media.digital' }
      ]
    },
    {
      name: 'barcode',
      label: 'confirm_game.field_barcode',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'Code-barres...'
    },
    {
      // What insurers ask for, and what tells two copies of one console apart.
      name: 'serial_number',
      label: 'confirm_game.field_serial_number',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata'
    },
    {
      name: 'quantity',
      label: 'confirm_game.field_quantity',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main'
    },
    {
      name: 'playStatus',
      label: 'confirm_game.field_status',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      showWhen: GAME_ONLY,
      options: [
        { value: 'to_play', label: 'confirm_game.status_to_play' },
        { value: 'playing', label: 'confirm_game.status_playing' },
        { value: 'played', label: 'confirm_game.status_played' }
      ]
    },
    {
      name: 'user_rating',
      label: 'confirm_game.field_rating',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: 4'
    },
    {
      name: 'comments',
      label: 'confirm_game.field_comments',
      type: 'textarea',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Comments'
    },
    {
      name: 'location',
      label: 'common.location',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.location'
    }
  ],

  cardBadge(item: any) {
    const fmt = (item.format || 'physical').toLowerCase();
    const opt = this.formats.find((f: any) => f.value === fmt);
    return { label: item.platform || 'Game', colorClass: (opt && opt.color) || 'bg-gray-600/90' };
  },

  getStats(allItems: any[]): Record<string, any> {
    // The game counts and tops are about games: a console is not a physical game.
    const items = allItems.filter(i => !isHardware(i));
    const countByFormat = (format: string) => {
      return items
        .filter(i => (i.format || '').toLowerCase() === format.toLowerCase())
        .reduce((acc, i) => acc + Number(i.quantity || 1), 0);
    };

    const getTop = (field: string) => {
      const map: Record<string, number> = {};
      let topName = 'N/A';
      let topCount = 0;
      items.forEach(item => {
        const name = item[field];
        if (name) {
          map[name] = (map[name] || 0) + 1;
          if (map[name] > topCount) {
            topCount = map[name];
            topName = name;
          }
        }
      });
      return { name: topName, count: topCount };
    };

    return {
      game_total: items.reduce((acc, i) => acc + Number(i.quantity || 1), 0),
      game_physical: countByFormat('physical'),
      game_collector: countByFormat('collector'),
      game_limited: countByFormat('limited'),
      game_steelbook: countByFormat('steelbook'),
      game_digital: countByFormat('digital'),
      game_developer: getTop('developer'),
      game_publisher: getTop('publisher'),
      game_platform: getTop('platform')
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      item_kind: obj.item_kind || 'game',
      // The line under the title: who made the game, or who made the hardware.
      developer: isHardware(obj) ? (obj.manufacturer || '') : (obj.developer || 'Unknown'),
      cover_image: obj.cover_image || '/ressources/logo.png',
      publisher: obj.publisher || '',
      year: obj.year || '',
      region: obj.region || '',
      playStatus: obj.playStatus || 'to_play',
      user_rating: obj.user_rating || 0,
      location: obj.location || '',
      genre: obj.genre || '',
      quantity: obj.quantity || 1
    };
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const igdbId = data.igdb_id;
    const matchPlatform = data.platform || 'other';
    const matchFormat = data.format || 'physical';
    const matchRegion = (data.region || '').trim();
    const matchBarcode = (data.barcode || '').trim();

    // A different-region edition (PAL/NTSC, etc.) or a different (non-empty) barcode is a
    // distinct copy, not a duplicate: it gets its own entry instead of bumping the first one's
    // quantity. An item with no region/barcode yet still matches (and gets those backfilled).
    const variant = and(
      textOrUnset('region', matchRegion),
      matchBarcode ? or(missing('barcode'), eq('barcode', ''), eq('barcode', matchBarcode)) : null
    );
    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Game'),
      matchPlatform ? eq('platform', matchPlatform) : null,
      matchFormat ? eq('format', matchFormat) : null,
      variant
    );

    if (igdbId) {
      const item = await db.items.findOne(and(owned, eq('igdb_id', parseInt(igdbId))), { defaults: true });
      if (item) return item;
    }

    return db.items.findOne(and(owned, ci('title', (data.title || '').trim())), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    if (data.igdb_id) matches.push(eq('igdb_id', parseInt(data.igdb_id)));
    const title = (data.title || '').trim();
    if (title) matches.push(ci('title', title));
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Game'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    if (!item) return [];
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('in_wishlist', false),
      eq('kind', 'Game'),
      ne('_id', idOf(item._id)),
      ci('title', String(item.title ?? ''))
    ));
  },

  mergeRefresh(item: any, details: any): Record<string, any> {
    const genres = details.genres || [];
    // A source with no box to offer (or a download that failed) keeps the one the item
    // has, rather than replacing it with nothing or with the generic logo IGDB falls back to.
    const freshCover = details.cover_image && details.cover_image !== '/ressources/logo.png'
      ? details.cover_image
      : '';

    if (isHardware(item)) {
      // A console reads back its own page: picture, year and summary, nothing a game has.
      return {
        cover_image: freshCover || item.cover_image,
        year: details.year || item.year,
        description: details.description || item.description,
        igdb_platform_slug: details.igdb_platform_slug || item.igdb_platform_slug
      };
    }

    return {
      cover_image: freshCover || item.cover_image,
      genres,
      genre: genres[0] || '',
      year: details.year,
      developer: details.developer || item.developer,
      publisher: details.publisher || item.publisher,
      // `description` holds the provider's summary shown on the detail page, so a refresh keeps it too
      description: details.description || item.description,
      // Fall back to what is already stored: a transient miss on the time-to-beat lookup
      // must not wipe out an estimate fetched earlier.
      completionHastily: details.completionHastily ?? item.completionHastily,
      completionNormally: details.completionNormally ?? item.completionNormally,
      completionCompletely: details.completionCompletely ?? item.completionCompletely
    };
  },

  // A console name with a space around it ("Xbox One ") reads as another console in the
  // filter menu, and the filter, which trims what it is asked, never finds it.
  normalizeForSave(data: Record<string, any>): void {
    if (typeof data.platform === 'string') data.platform = cleanPlatform(data.platform) || 'other';
  },

  // The same for the games saved before, typed in, imported or restored.
  async migrateItems(): Promise<number> {
    const items = await db.items.find(eq('kind', 'Game'), { fields: ['platform'] });
    const changes = (items as any[])
      .filter(item => typeof item.platform === 'string' && cleanPlatform(item.platform) !== item.platform)
      .map(item => ({ id: item._id, patch: { set: { platform: cleanPlatform(item.platform) || 'other' } } }));
    if (changes.length > 0) await db.items.updateEach(changes);
    return changes.length;
  },

  getManualDefaults(): Record<string, any> {
    return {
      title: '',
      item_kind: 'game',
      manufacturer: '',
      serial_number: '',
      developer: '',
      publisher: '',
      year: '',
      barcode: '',
      platform: 'other',
      region: '',
      format: 'physical',
      quantity: 1,
      playStatus: 'to_play',
      user_rating: 0,
      comments: '',
      location: '',
      cover_image: '/ressources/logo.png',
      user_image: ''
    };
  }
};

export default gamesPlugin;

/** A console name without spaces around it, and single spaces inside it. */
export function cleanPlatform(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
