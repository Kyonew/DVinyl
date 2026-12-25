import path from 'path';
import { PluginDefinition } from '../../core/types';
import { sourceFromProvider } from '../../core/sources';
import { TMDBProvider, tmdbFetch, isProfilePath, MAX_CONFIGURABLE_CAST } from './tmdb';
import { dvdImporters } from './importers';
import { escapeRegExp, PermanentRefreshError, editStamp, splitTagFields } from '../../core/helpers';
import { db } from '../../core/db';
import { and, ci, eq, idOf, isId, isIn, missing, ne, or, textOrUnset, Filter } from '../../core/db/query';
import { describeOwnedSeasons } from './constants';
import { metadataLanguage, withRegion } from '../../core/metadataLanguage';
import { holdsFormat } from '../../core/extraFormats';

const tmdbProvider = new TMDBProvider();

// The database this plugin has always searched. The migration attributes every item
// saved before sources existed to this id, so it must never change.
const tmdb = sourceFromProvider(tmdbProvider, {
  id: 'tmdb',
  requiredEnvKeys: ['TMDB_API_KEY'],
  async searchImages(query: string, options?: { language?: string }): Promise<string[]> {
    const tmdbApiKey = process.env.TMDB_API_KEY;
    if (!tmdbApiKey) throw new Error('Missing TMDB API Key');
    const tmdbLang = withRegion(options?.language);
    const data = await tmdbFetch(
      'search/multi',
      { query, language: tmdbLang },
      { headers: { 'User-Agent': 'DVinylApp/2.0' }, signal: AbortSignal.timeout(10000) }
    );
    return (data.results || [])
      .filter((item: any) => item.poster_path)
      .map((item: any) => `https://image.tmdb.org/t/p/w500${item.poster_path}`);
  }
});

// A show and a film may share a TMDB id, so an id only matches within its media type.
// An item stored before the media type existed is a film.
function sameMediaType(mediaType: unknown): Filter {
  return mediaType === 'tv' ? eq('media_type', 'tv') : isIn('media_type', ['movie', null]);
}

export const dvdPlugin: PluginDefinition = {
  id: 'dvd',
  kind: 'Dvd',
  label: 'media.dvd_gen',
  i18nKey: 'dvd',
  order: 30,
  externalIdField: 'tmdb_id',
  creatorSearchFields: ['studio'],
  summaryField: { label: 'confirm_dvd.studio_label', field: 'studio' },
  externalLink(item: any) {
    return item.tmdb_id ? { label: 'TMDB', url: `https://www.themoviedb.org/${item.media_type === 'tv' ? 'tv' : 'movie'}/${item.tmdb_id}` } : null;
  },
  icon: 'film',
  routePrefix: '/dvd',
  collectionType: 'dvd',
  creatorField: 'director',
  // The parts of a copy, rated apart (core/copyCondition.ts).
  conditionParts: [
    { id: 'disc', label: 'condition.part_disc', icon: 'disc' },
    { id: 'case', label: 'condition.part_case', icon: 'case' },
    { id: 'slipcover', label: 'condition.part_slipcover', icon: 'slipcover' }
  ],
  // A film is also looked for by its original title and by who is in it.
  extraSearchFields: ['studio', 'original_title', 'cast'],
  supportsBarcodeSearch: true,
  barcodeNoiseTerms: ['DVD', 'Blu-ray', 'Blu Ray', 'Bluray', '4K', 'UHD', 'Ultra HD', 'Coffret', 'Edition', 'Édition', 'Steelbook', 'Combo', 'Region A', 'Region B', 'Region C', 'Region Free', 'Region 1', 'Region 2', 'Region 4', 'Pre-order', 'Preorder'],
  sources: [tmdb],
  imageSearchType: 'movie',
  duplicateCheckFields: ['format', 'zone'],
  aspectRatioClass: 'aspect-[2/3]',
  importers: dvdImporters,
  partialsPath: 'plugins/dvds/partials',
  detailZones: [
    { id: 'badge', partial: 'dvd-status.ejs' },
    { id: 'sidebar', partial: 'status-blocks.ejs' },
    { id: 'content', partial: 'cast.ejs' },
    { id: 'content', partial: 'seasons-list.ejs' }
  ],

  fastAddOptions: [
    { value: 'dvd', label: 'media.dvd_gen', icon: 'fa-film', color: 'peer-checked:bg-red-600', url: '/add-dvd' }
  ],

  apiRoutes: [
    {
      // What the owner records about one episode: seen or not, what they thought, what they
      // want to remember. Addressed by episode number rather than by subdocument id, which
      // is what the page already has and what survives a metadata refresh rebuilding the
      // array.
      method: 'post',
      path: '/api/dvd/:id/episode/:number/meta',
      requireEditor: true,
      async handler(req: any, res: any): Promise<any> {
        try {
          const number = parseInt(req.params.number, 10);
          if (!isId(req.params.id) || !Number.isInteger(number)) {
            return res.status(404).json({ success: false, error: 'Not found' });
          }

          const body = req.body || {};
          const set: Record<string, any> = {};
          const unset: string[] = [];

          if ('watched' in body) set.watched = body.watched === true || body.watched === 'true';

          if ('rating' in body) {
            const rating = Number(body.rating);
            if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
              return res.status(400).json({ success: false, error: 'Invalid rating' });
            }
            // Clicking the star already lit means "no rating", not "zero stars".
            if (rating === 0) unset.push('rating');
            else set.rating = rating;
          }

          if ('notes' in body) {
            const notes = String(body.notes || '').trim().slice(0, 2000);
            if (notes) set.notes = notes;
            else unset.push('notes');
          }

          if (Object.keys(set).length === 0 && unset.length === 0) {
            return res.status(400).json({ success: false, error: 'Nothing to update' });
          }

          // Written as a Dvd item: only that type stores episodes.
          const result = await db.items.updateListRecord(
            and(eq('_id', req.params.id), eq('collection', idOf(res.locals.activeCollectionId)), eq('kind', 'Dvd')),
            { list: 'episodes', where: { number }, set, unset },
            { set: editStamp(req.user._id) },
            { kind: 'Dvd' }
          );
          if (result.matched === 0) {
            return res.status(404).json({ success: false, error: 'Not found' });
          }
          res.json({ success: true });
        } catch (err: any) {
          console.error('[ERR] dvd episode meta:', err.message);
          res.status(500).json({ success: false, error: 'Server error' });
        }
      }
    },
    {
      // The episode list of one season of a show, reached from the duration pill on the
      // item page. A page of its own rather than a block on that page: a season runs to
      // twenty episodes with their synopses, which would bury everything else.
      method: 'get',
      path: '/dvd/:id/episodes',
      // What a season holds is part of what it is, so a public link that shows the season
      // shows its episodes too. Read-only either way: the annotations below need edit
      // rights on the collection, which a share visitor never has.
      allowShareView: true,
      async handler(req: any, res: any): Promise<any> {
        try {
          const item: any = isId(req.params.id) ? await db.items.findOne(and(
            eq('_id', req.params.id),
            eq('collection', idOf(res.locals.activeCollectionId)),
            eq('kind', 'Dvd')
          )) : null;

          if (!item || item.media_type !== 'tv' || !item.tmdb_id) {
            return res.status(404).send(req.t('errors.not_found'));
          }

          // A season carries its own episodes, so its page needs nothing from TMDB and
          // shows no season picker: the other seasons are items of their own, listed on
          // the show. Everything else (a series held as one box set, an item added before
          // the episodes were stored) still reads them live and can browse seasons.
          const stored = Array.isArray(item.episodes) ? item.episodes : [];
          if (typeof item.season === 'number' && stored.length > 0) {
            return res.render(path.join(__dirname, 'partials/episodes'), {
              item,
              seasons: [],
              currentSeason: item.season,
              episodes: stored,
              user: res.locals.user
            });
          }

          const asked = req.query.season !== undefined ? Number(req.query.season) : item.season;
          const { seasons, season, episodes } = await new TMDBProvider()
            .getSeasonEpisodes(item.tmdb_id, asked ?? null, metadataLanguage(req));

          res.render(path.join(__dirname, 'partials/episodes'), {
            item,
            seasons,
            currentSeason: season,
            episodes,
            user: res.locals.user
          });
        } catch (err: any) {
          console.error('[ERR] dvd episodes:', err.message);
          res.status(500).send(req.t('errors.generic_server_error'));
        }
      }
    }
  ],


  navbarShortcuts: [
    { id: 'dvd', label: 'media.dvd_gen', url: '/collection?type=dvd' },
    { id: 'dvd_dvd', label: 'media.dvd', url: '/collection?type=dvd&format=dvd' },
    { id: 'dvd_bluray', label: 'media.bluray', url: '/collection?type=dvd&format=bluray' },
    { id: 'dvd_4k', label: 'media.4k', url: '/collection?type=dvd&format=4k' },
    { id: 'dvd_vhs', label: 'media.vhs', url: '/collection?type=dvd&format=vhs' },
    { id: 'dvd_laserdisc', label: 'media.laserdisc', url: '/collection?type=dvd&format=laserdisc' },
    { id: 'dvd_digital', label: 'media.digital', url: '/collection?type=dvd&format=digital' }
  ],

  statsWidgets: [
    { id: 'dvd_total', label: 'stats.dvd_total_label', icon: 'fa-film', color: 'bg-blue-100 dark:bg-blue-900/30', text: 'text-blue-600', kind: 'count', link: {} },
    { id: 'dvd_dvd', label: 'media.dvds', icon: 'fa-compact-disc', color: 'bg-sky-100 dark:bg-sky-900/30', text: 'text-sky-600', kind: 'count', link: { format: 'dvd' } },
    { id: 'dvd_bluray', label: 'media.blurays', icon: 'fa-circle-dot', color: 'bg-indigo-100 dark:bg-indigo-900/30', text: 'text-indigo-600', kind: 'count', link: { format: 'bluray' } },
    { id: 'dvd_4k', label: 'media.4k_pl', icon: 'fa-wand-magic-sparkles', color: 'bg-red-100 dark:bg-red-900/30', text: 'text-red-600', kind: 'count', link: { format: '4k' } },
    { id: 'dvd_vhs', label: 'media.vhss', icon: 'fa-tape', color: 'bg-stone-100 dark:bg-stone-900/30', text: 'text-stone-600', kind: 'count', link: { format: 'vhs' } },
    { id: 'dvd_laserdisc', label: 'media.laserdiscs', icon: 'fa-compact-disc', color: 'bg-teal-100 dark:bg-teal-900/30', text: 'text-teal-600', kind: 'count', link: { format: 'laserdisc' } },
    { id: 'dvd_digital', label: 'media.digital', icon: 'fa-cloud', color: 'bg-cyan-100 dark:bg-cyan-900/30', text: 'text-cyan-600', kind: 'count', link: { format: 'digital' } },
    { id: 'director', label: 'stats.top_director_label', icon: 'fa-clapperboard', color: 'bg-red-100 dark:bg-red-500/20', kind: 'top', link: { field: 'director' } },
    { id: 'studio', label: 'stats.top_studio_label', icon: 'fa-video', color: 'bg-rose-100 dark:bg-rose-500/20', kind: 'top', link: { field: 'studio' } }
  ],

  defaultCardFields: ['director'],

  // IMDB ids are what most people have at hand (and what CSV exports carry), while the
  // field holds TMDB's: an IMDB id typed in is looked up on TMDB.
  async resolveExternalId(value: string, context: { language: string }) {
    if (!process.env.TMDB_API_KEY) throw new Error('TMDB_API_KEY missing');
    return tmdbProvider.findByImdbId(value.trim(), context.language);
  },

  // The cast field posts its names as one comma-separated line.
  normalizeForSave(data: Record<string, any>): void {
    splitTagFields(data, ['cast']);
    // Posted by the confirm page, so anything could arrive: only plain text and TMDB
    // portrait paths are kept. Always allow previously imported credits, even if the
    // instance's TMDB import limit has since been lowered.
    if (data.cast_details !== undefined) {
      data.cast_details = (Array.isArray(data.cast_details) ? data.cast_details : [])
        .filter((c: any) => c && typeof c.name === 'string' && c.name.trim())
        .slice(0, MAX_CONFIGURABLE_CAST)
        .map((c: any) => ({
          name: c.name.trim().slice(0, 200),
          character: typeof c.character === 'string' ? c.character.trim().slice(0, 200) : '',
          photo: isProfilePath(c.photo) ? c.photo : '',
          tmdb_id: Number.isInteger(c.tmdb_id) ? c.tmdb_id : null
        }));
    }
  },

  storedFields: {
    director: { type: 'text', required: true },
    // The title in its own language, when TMDB gave the item another one ("The Shawshank
    // Redemption" under "Skazani na Shawshank"). Empty when the two are the same.
    original_title: { type: 'text', default: '' },
    // The leading actors, in billing order.
    cast: { type: 'texts', default: [] },
    // What TMDB says about each of them: the part they play and their portrait. Shown on
    // the item page for the names still in `cast`, so taking a name out by hand takes its
    // portrait away too. Never typed in, only filled by TMDB.
    cast_details: {
      type: 'records',
      fields: {
        name: { type: 'text' },
        character: { type: 'text' },
        photo: { type: 'text' },
        tmdb_id: { type: 'number' }
      }
    },
    studio: { type: 'text' },
    duration: { type: 'text' },
    rating: { type: 'text' },
    zone: { type: 'text' },
    tmdb_id: { type: 'number' },
    media_type: { type: 'text', values: ['movie', 'tv'], default: 'movie' },
    // Which season of a show this item is, when it is one season rather than the whole
    // series. Absent on films and on a series held as a single item, which is what every
    // item added before this existed is.
    season: { type: 'number' },
    // The episodes of that season, stored rather than read from TMDB on each visit: this
    // is what a personal note, a rating or a "seen" mark will be attached to, and none of
    // that can hang off something refetched every time. Filled when the season is added
    // and on a metadata refresh, so a show added before this existed picks them up.
    episodes: {
      type: 'records',
      fields: {
        number: { type: 'number' },
        name: { type: 'text' },
        runtime: { type: 'number' },
        air_date: { type: 'text' },
        overview: { type: 'text' },
        // What the owner adds, as opposed to what TMDB provides above. Kept on the same
        // record so a refresh has to preserve it deliberately rather than by luck.
        watched: { type: 'boolean', default: false },
        rating: { type: 'number', min: 0, max: 5 },
        notes: { type: 'text' }
      }
    },
    format: { type: 'text', values: ['dvd', 'bluray', '4k', 'vhs', 'laserdisc', 'digital'], default: 'dvd' },
    is_boxset: { type: 'boolean', default: false },
    watchStatus: { type: 'text', values: ['to_watch', 'watching', 'watched'], default: 'to_watch' },
    user_rating: { type: 'number', min: 0, max: 5, default: 0 },
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] },
    styles: { type: 'texts', default: [] },
    description: { type: 'text', default: '' }
  },

  // A 4K UHD box very often holds the Blu-ray too.
  multipleFormats: true,
  formats: [
    { value: 'dvd', label: 'media.dvd', color: 'bg-sky-600/90' },
    { value: 'bluray', label: 'media.bluray', color: 'bg-indigo-700/90' },
    { value: '4k', label: 'media.4k', color: 'bg-red-600/90' },
    { value: 'vhs', label: 'media.vhs', color: 'bg-amber-600/90' },
    { value: 'laserdisc', label: 'media.laserdisc', color: 'bg-purple-600/90' },
    { value: 'digital', label: 'media.digital', color: 'bg-cyan-600/90' }
  ],

  // A DVD keep case against the slimmer Blu-ray case, the VHS cassette that dwarfs
  // both, and the LaserDisc, which is a 12" sleeve by another name.
  spineSize: {
    dvd: { thickness: 14, height: 190, shape: 'case' },
    bluray: { thickness: 12, height: 171, shape: 'case' },
    '4k': { thickness: 12, height: 171, shape: 'case' },
    vhs: { thickness: 25, height: 188, shape: 'case' },
    laserdisc: { thickness: 4, height: 315, shape: 'sleeve' },
    digital: { thickness: 5, height: 171 }
  },

  formFields: [
    {
      // Renders nothing unless TMDB answered with a show and its season list, so films and
      // hand-added items never see it.
      name: 'season_picker',
      label: 'confirm_dvd.season_label',
      type: 'custom',
      partial: 'season-picker.ejs',
      showIn: ['confirm'],
      showCondition: 'api-only',
      group: 'main'
    },
    {
      name: 'title',
      label: 'confirm_dvd.field_title',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'original_title',
      label: 'confirm_dvd.field_original_title',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'director',
      label: 'confirm_dvd.field_director',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      // Drawn as a row of portraits on the item page (partials/cast.ejs), not in the grid.
      name: 'cast',
      label: 'confirm_dvd.field_cast',
      type: 'tags',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata'
    },
    {
      // Carries the parts and portraits from the confirm page to the save, as cast_details_json.
      name: 'cast_details',
      label: 'confirm_dvd.field_cast',
      type: 'custom',
      partial: 'cast-details-input.ejs',
      showIn: ['confirm'],
      showCondition: 'api-only',
      group: 'metadata'
    },
    {
      name: 'studio',
      label: 'confirm_dvd.field_studio',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_dvd.field_studio'
    },
    {
      name: 'year',
      label: 'confirm_dvd.field_year',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.year'
    },
    {
      name: 'barcode',
      label: 'confirm_dvd.barcode_label',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'EAN...'
    },
    {
      name: 'format',
      label: 'confirm_dvd.field_format',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      options: [
        { value: 'dvd', label: 'media.dvd' },
        { value: 'bluray', label: 'media.bluray' },
        { value: '4k', label: 'media.4k' },
        { value: 'vhs', label: 'media.vhs' },
        { value: 'laserdisc', label: 'media.laserdisc' },
        { value: 'digital', label: 'media.digital' }
      ]
    },
    {
      name: 'media_type',
      label: 'confirm_dvd.field_media_type',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      options: [
        { value: 'movie', label: 'confirm_dvd.media_type_movie' },
        { value: 'tv', label: 'confirm_dvd.media_type_tv' }
      ]
    },
    {
      name: 'quantity',
      label: 'confirm_dvd.field_quantity',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main'
    },
    {
      name: 'duration',
      label: 'confirm_dvd.field_duration',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: 120 min'
    },
    {
      name: 'zone',
      label: 'confirm_dvd.field_zone',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: Zone B'
    },
    {
      name: 'is_boxset',
      label: 'confirm_dvd.field_is_boxset',
      type: 'boolean',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata'
    },
    {
      name: 'watchStatus',
      label: 'confirm_dvd.field_watch_status',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      options: [
        { value: 'to_watch', label: 'confirm_dvd.status_to_watch' },
        { value: 'watching', label: 'confirm_dvd.status_watching' },
        { value: 'watched', label: 'confirm_dvd.status_watched' }
      ]
    },
    {
      name: 'user_rating',
      label: 'confirm_dvd.field_rating',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: 4'
    },
    {
      name: 'comments',
      label: 'confirm_dvd.field_comments',
      type: 'textarea',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_dvd.comments_placeholder'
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

  getStats(items: any[]): Record<string, any> {
    const countByFormat = (format: string) => {
      return items
        .filter(i => holdsFormat(i, format))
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
      dvd_total: items.reduce((acc, i) => acc + Number(i.quantity || 1), 0),
      dvd_dvd: countByFormat('dvd'),
      dvd_bluray: countByFormat('bluray'),
      dvd_4k: countByFormat('4k'),
      dvd_vhs: countByFormat('vhs'),
      dvd_laserdisc: countByFormat('laserdisc'),
      dvd_digital: countByFormat('digital'),
      director: getTop('director'),
      studio: getTop('studio')
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      director: obj.director || 'Unknown',
      // media_type holds the movie/tv distinction (used by externalLink + the edit select);
      // the physical format lives in `format` and drives the badges via the views.
      media_type: obj.media_type || 'movie',
      cover_image: obj.cover_image || '/ressources/logo.png',
      studio: obj.studio || '',
      year: obj.year || '',
      duration: obj.duration || '',
      zone: obj.zone || '',
      watchStatus: obj.watchStatus || 'to_watch',
      user_rating: obj.user_rating || 0,
      is_boxset: obj.is_boxset || false,
      location: obj.location || '',
      genre: obj.genre || '',
      quantity: obj.quantity || 1
    };
  },

  cardContains(item: any, contains: any[]): { key: string; params: Record<string, any> } | null {
    return describeOwnedSeasons((contains || []).map(c => c.season));
  },

  /**
   * A show is a holder and its seasons are the items: each has its own cover, year and
   * episode list, and the collection shows the holder alone.
   *
   * The form says which seasons are owned, one ticked box each. The show is created if it
   * is not there yet, and every ticked season it does not already hold is attached to it,
   * so ticking the whole list on a show that already has season 1 adds the rest and
   * nothing else.
   *
   * Adding a second season later finds the show already there and attaches to it, which is
   * also why the whole thing needs to own the step: the core would have taken the show for
   * a duplicate of itself and merely bumped its quantity.
   */
  async handleCreate(data: Record<string, any>, ctx: {
    body: Record<string, any>;
    ownerId: any;
    collectionId: any;
    visible: Filter;
    language?: string;
  }): Promise<boolean> {
    // The form posts one value per ticked box, which arrives as a string on its own when a
    // single season was picked.
    const ticked = ctx.body.seasons === undefined ? [] : [ctx.body.seasons].flat();
    const wanted = ticked
      .map((value: any) => parseInt(String(value), 10))
      .filter((number: number) => Number.isInteger(number));

    // Nothing ticked means nothing was said about seasons, so the show is added as the
    // single item it has always been. That is the standard path, not a case to handle here.
    if (data.media_type !== 'tv' || !data.tmdb_id || wanted.length === 0) {
      return false;
    }

    const provider = new TMDBProvider();
    const externalId = `tv_${data.tmdb_id}`;
    const show = await provider.getDetails(externalId, { language: ctx.language });

    // What the person chose on the form and expects to apply to everything they are
    // adding: the edition they own, where it sits, what it cost them. The identity of
    // each item (title, year, cover, season, synopsis) comes from TMDB instead.
    const shared: Record<string, any> = { ...data };
    for (const key of ['title', 'year', 'cover_image', 'description', 'duration', 'season', 'seasons', 'creator']) {
      delete shared[key];
    }

    // Both types accepted: instances that ran a version where an edit stored the id as a
    // string still hold a few of those, and the holder must be found all the same rather
    // than silently duplicated.
    const numericId = parseInt(String(data.tmdb_id));
    const holder = await db.items.findOne(and(
      eq('collection', idOf(ctx.collectionId)),
      eq('kind', 'Dvd'),
      isIn('tmdb_id', [numericId, String(numericId)]),
      // TMDB ids are unique only within a media type, so a movie can share this numeric
      // id with an unrelated show. Only a TV item can hold seasons; scoping to it stops
      // the seasons being filed under a same-id movie.
      eq('media_type', 'tv'),
      missing('parent'),
      ctx.visible
    ));

    // Created as Dvd items (the `kind` below): director, tmdb_id and season are fields of
    // that type, which an item of no type would drop without a word.
    const holderId = holder
      ? holder._id
      : (await db.items.create({
        kind: 'Dvd',
        ...shared,
        title: show.title,
        year: show.year,
        cover_image: show.cover_image,
        description: show.description,
        duration: show.duration,
        director: show.director || data.director,
        original_title: show.original_title || '',
        cast: show.cast || [],
        cast_details: show.cast_details || [],
        owner: ctx.ownerId,
        collection: ctx.collectionId
      }))._id;

    // Seasons already owned are left alone rather than duplicated: ticking the whole list
    // when one season is already there adds only what is missing.
    const owned = new Set(
      (await db.items.find(eq('parent', idOf(holderId)), { fields: ['season'] }))
        .map((s: any) => s.season)
    );

    let added = 0;
    for (const number of wanted) {
      if (owned.has(number)) continue;
      const seasonData = await provider.getDetails(externalId, { language: ctx.language, season: number });
      await db.items.create({
        ...shared,
        kind: 'Dvd',
        title: seasonData.title,
        year: seasonData.year,
        cover_image: seasonData.cover_image,
        description: seasonData.description,
        duration: seasonData.duration,
        director: seasonData.director || data.director,
        original_title: seasonData.original_title || '',
        cast: seasonData.cast || [],
        cast_details: seasonData.cast_details || [],
        season: number,
        parent: holderId,
        owner: ctx.ownerId,
        collection: ctx.collectionId,
        // Stored with the season rather than fetched each time the page opens: they are
        // what a personal note will hang off, and a note needs something that persists.
        episodes: seasonData.episodes || []
      });
      added++;
    }

    // The show is the only thing on the shelf, so it has to carry the date of the last
    // season put on it: bought today and left at its old date, it would sit halfway down a
    // list sorted by recent additions, where nobody would look for what they just added.
    // Same reasoning as a move to or from the wishlist, which already resets this.
    if (holder && added > 0) {
      await db.items.updateOne(eq('_id', idOf(holderId)), { set: { added_at: new Date(), ...editStamp(ctx.ownerId) } });
    }

    return true;
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const tmdbId = data.tmdb_id;
    const matchFormat = data.format || 'dvd';
    const matchZone = (data.zone || '').trim();
    const matchBarcode = (data.barcode || '').trim();
    // Every season of a show shares one tmdb_id, so without this the second season added
    // would be taken for a copy of the first. The whole series is its own case again: a
    // season is not the box set, and the box set is not a season.
    const rawSeason = data.season;
    const matchSeason = (rawSeason === undefined || rawSeason === null || rawSeason === '')
      ? null
      : parseInt(String(rawSeason), 10);

    // A different-zone edition or a different (non-empty) barcode is a distinct copy, not a
    // duplicate: it gets its own entry. An item with no zone/barcode yet still matches
    // (and gets those backfilled).
    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Dvd'),
      matchFormat ? eq('format', matchFormat) : null,
      textOrUnset('zone', matchZone),
      matchBarcode ? or(missing('barcode'), eq('barcode', ''), eq('barcode', matchBarcode)) : null,
      matchSeason !== null && !Number.isNaN(matchSeason)
        ? eq('season', matchSeason)
        : or(missing('season'), eq('season', null))
    );

    if (tmdbId) {
      const item = await db.items.findOne(and(
        owned,
        eq('tmdb_id', parseInt(tmdbId)),
        // TMDB ids are only unique within a media type: movie 155 and tv 155 are
        // different works. Without this, adding a show whose id matches an owned movie
        // (or vice versa) treats it as a duplicate of that movie. A legacy movie item
        // without media_type is matched as a movie as well.
        sameMediaType(data.media_type)
      ), { defaults: true });
      if (item) return item;
    }

    return db.items.findOne(and(
      owned,
      ci('title', (data.title || '').trim()),
      ci('director', (data.director || data.creator || '').trim())
    ), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    if (data.tmdb_id) {
      // Match the id together with the media type: a movie and a show can share a numeric
      // tmdb_id, so the id alone would flag an unrelated work as a potential duplicate.
      matches.push(and(eq('tmdb_id', parseInt(data.tmdb_id)), sameMediaType(data.media_type)));
    }
    const title = (data.title || '').trim();
    const director = (data.director || data.creator || '').trim();
    if (title && director) {
      matches.push(and(ci('title', title), ci('director', director)));
    }
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Dvd'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    if (!item) return [];
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('in_wishlist', false),
      eq('kind', 'Dvd'),
      ne('_id', idOf(item._id)),
      ci('title', String(item.title ?? '')),
      ci('director', String(item.director ?? ''))
    ));
  },

  getManualDefaults(): Record<string, any> {
    return {
      title: '',
      director: '',
      studio: '',
      year: '',
      barcode: '',
      format: 'dvd',
      media_type: 'movie',
      quantity: 1,
      duration: '',
      zone: '',
      is_boxset: false,
      watchStatus: 'to_watch',
      user_rating: 0,
      comments: '',
      location: '',
      cover_image: '/ressources/logo.png',
      user_image: ''
    };
  },

  async refreshItem(item: any, req: any): Promise<Record<string, any>> {
    if (!item.tmdb_id) {
      throw new PermanentRefreshError('No TMDB ID to refresh');
    }

    const tmdbApiKey = process.env.TMDB_API_KEY;
    if (!tmdbApiKey) throw new PermanentRefreshError("TMDB_API_KEY missing");

    // A season is refreshed against the season, not against the show. Read from the show
    // endpoint it would come back wearing the show's title, poster and year, which is the
    // opposite of what a refresh is for. This is also where a season added before the
    // episodes were stored picks them up.
    const isSeason = item.media_type === 'tv' && typeof item.season === 'number';
    const fresh: any = await new TMDBProvider().getDetails(`${item.media_type || 'movie'}_${item.tmdb_id}`, {
      language: metadataLanguage(req),
      ...(isSeason ? { season: item.season } : {})
    });

    const patch: Record<string, any> = {
      year: fresh.year,
      duration: fresh.duration,
      cover_image: fresh.cover_image,
      description: fresh.description,
      director: fresh.director,
      studio: fresh.studio,
      original_title: fresh.original_title || '',
      cast: fresh.cast || [],
      cast_details: fresh.cast_details || [],
      genres: fresh.genres || [],
      // keep the singular `genre` in sync so the genre filter/distinct queries don't go stale
      genre: (fresh.genres || [])[0] || ''
    };
    if (!isSeason) return patch;

    return {
      ...patch,
      title: fresh.title,
      // TMDB owns the title, the runtime and the synopsis; the owner owns whether they
      // watched it, what they thought of it and what they wrote down. Merged by episode
      // number rather than replaced, otherwise a refresh for a corrected air date would
      // quietly wipe every note on the season.
      episodes: (fresh.episodes || []).map((episode: any) => {
        const mine = (item.episodes || []).find((e: any) => e.number === episode.number);
        return mine
          ? { ...episode, watched: mine.watched, rating: mine.rating, notes: mine.notes }
          : episode;
      })
    };
  }
};

export default dvdPlugin;
