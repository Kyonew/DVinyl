import { discogsGrade } from './discogsFields';
import { conditionPartField } from '../../core/copyCondition';
import { migrateSleeveSettings } from './sleeveSettings';
import { PluginDefinition } from '../../core/types';
import { sourceFromProvider, imageSourceFrom } from '../../core/sources';
import { DiscogsProvider } from './discogs';
import { DISCOGS_CURRENCIES, STANDARD_FORMAT_TERMS } from './constants';
import { cleanArtists, cleanName, pressingFromDiscogs } from './pressing';
import { tracklistOf } from './tracks';
import { DISC_SIZES, RELEASE_TYPES, SPEEDS, mediaOfFormat, otherMediaFromDiscogs, physicalForMedium, physicalFrom, physicalFromDiscogs, wordsOf } from './formatDetails';
import { musicImporters } from './importers';
import { musicApiRoutes, discogsGalleryImages } from './apiRoutes';
import { escapeRegExp, fetchJson, isBarcodeQuery, PermanentRefreshError, syncStamp } from '../../core/helpers';
import { db } from '../../core/db';
import { and, blank, ci, eq, idOf, ne, or, textOrUnset, Filter } from '../../core/db/query';
import { holdsFormat } from '../../core/extraFormats';

const discogsProvider = new DiscogsProvider();

// The database this plugin has always searched. The migration attributes every item
// saved before sources existed to this id, so it must never change.
const discogs = sourceFromProvider(discogsProvider, {
  id: 'discogs',
  itemUrl: (id: string) => `https://www.discogs.com/release/${id}`,
  // A barcode is searched as one (see DiscogsProvider.search), so a single hit is that
  // release. Several pressings often share a code, and then the list is shown as usual.
  exactQuery: (query: string) => isBarcodeQuery(query),
  // Everything a release holds a picture of, sleeve and labels included.
  searchImages: (query: string) => discogsGalleryImages(query)
});

// Cover art only, and no item behind it: nothing is ever added or attributed to iTunes.
// It sits next to Discogs rather than replacing it, because the two answer different
// halves of the same question: a clean square cover, and the object in the hand.
const itunes = imageSourceFrom({
  id: 'itunes',
  name: 'iTunes',
  async searchImages(query: string): Promise<string[]> {
    const data = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=12`,
      { headers: { 'User-Agent': 'DVinylApp/2.0' }, signal: AbortSignal.timeout(10000) }
    );
    return (data.results || []).map((item: any) => item.artworkUrl100.replace('100x100bb.jpg', '600x600bb.jpg'));
  }
});

export const musicPlugin: PluginDefinition = {
  id: 'music',
  kind: 'Music',
  label: 'media.music',
  i18nKey: 'vinyl',
  order: 10,
  enabledByDefault: true,
  externalIdField: 'discogs_id',
  externalIdIsEdition: true,
  // Pressing details matter to a few collectors and fill a long page for everyone else.
  detailFolded: ['pressing_plant', 'mastering_studio', 'mastering_engineer', 'rights_society', 'cutting_method', 'runouts', 'pressing_notes'],
  externalIdLabel: 'edit_vinyl.discogs_id_label',
  externalIdHint: 'edit_vinyl.discogs_id_hint',
  matchesLegacyItems: true,
  pathAliases: ['vinyl', 'cd', 'cassette', 'discogs'],
  creatorSearchFields: ['label'],
  summaryField: { label: 'confirm_vinyl.label_label', field: 'label' },
  bulkRefreshDelayMs: 1500,
  supportsPriceEstimate: true,
  externalLink(item: any) {
    return item.discogs_id ? { label: 'Discogs', url: `https://www.discogs.com/release/${item.discogs_id}` } : null;
  },
  icon: 'record-vinyl',
  routePrefix: '/album',
  collectionType: 'music',
  creatorField: 'artist',
  // The record trade grades the disc and its sleeve apart (core/copyCondition.ts).
  conditionScale: 'grades',
  conditionParts: [
    { id: 'media', label: 'condition.part_media', icon: 'record', csvAliases: ['Media Condition', 'Collection Media Condition'] },
    { id: 'sleeve', label: 'condition.part_sleeve', icon: 'sleeve', csvAliases: ['confirm_vinyl.sleeve_condition_label', 'sleeve_condition', 'Collection Sleeve Condition'] }
  ],
  extraSearchFields: ['tracklist.title', 'tracklist.artist', 'tracklist.tags', 'runouts.inscription', 'runouts.matrix', 'runouts.stamper', 'runouts.notes', 'pressing_plant', 'mastering_studio', 'mastering_engineer', 'cutting_method', 'pressing_notes', 'catalog_number'],
  supportsBarcodeSearch: false,
  aspectRatioClass: 'aspect-square',
  imageLabels: { main: 'detail.official_cover' },
  duplicateCheckFields: ['media_type', 'variant_color'],
  copyDropFields: ['discogs_id', 'source', 'source_id'],

  fastAddOptions: [
    { value: 'vinyl', label: 'media.vinyls', icon: 'fa-record-vinyl', color: 'peer-checked:bg-green-600', url: '/add-music?format=vinyl' },
    { value: 'cd', label: 'media.cds', icon: 'fa-compact-disc', color: 'peer-checked:bg-blue-600', url: '/add-music?format=cd' },
    { value: 'cassette', label: 'media.cassettes', icon: 'fa-tape', color: 'peer-checked:bg-orange-600', url: '/add-music?format=cassette' }
  ],

  // Collection-level buttons, rendered generically by the core (see CollectionAction).
  collectionActions: [
    {
      id: 'estimate',
      label: 'index.btn_estimate',
      icon: 'fa-calculator',
      tooltip: 'index.btn_estimate',
      behavior: 'estimate',
      estimate: {
        idsEndpoint: '/api/collection/ids',
        estimateEndpoint: '/api/estimate',
        idField: 'discogs_id',
        quotes: { by: 'Discogs', in: DISCOGS_CURRENCIES, onItemPage: true },
        maxMultiplier: 1.3,
        snapshotEndpoint: '/api/estimate/snapshot',
        historyEndpoint: '/api/estimate/history'
      }
    },
    {
      id: 'discogs-sync',
      label: 'collection.refresh',
      icon: 'fa-sync',
      tooltip: 'collection.refresh_tooltip',
      behavior: 'importer-sync',
      importerId: 'discogs',
      requiresUserData: 'discogsUsername'
    }
  ],


  navbarShortcuts: [
    { id: 'music', label: 'media.music', url: '/collection?type=music' },
    { id: 'music_vinyl', label: 'media.vinyls', url: '/collection?type=music&format=vinyl' },
    { id: 'music_cd', label: 'media.cds', url: '/collection?type=music&format=cd' },
    { id: 'music_cassette', label: 'media.cassettes', url: '/collection?type=music&format=cassette' },
    { id: 'music_digital', label: 'media.digital', url: '/collection?type=music&format=digital' }
  ],

  statsWidgets: [
    { id: 'vinyl', label: 'media.vinyls', icon: 'fa-record-vinyl', color: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-600', kind: 'count', link: { format: 'vinyl' } },
    { id: 'cd', label: 'media.cds', icon: 'fa-compact-disc', color: 'bg-blue-100 dark:bg-blue-900/30', text: 'text-blue-600', kind: 'count', link: { format: 'cd' } },
    { id: 'cassette', label: 'media.cassettes', icon: 'fa-tape', color: 'bg-orange-100 dark:bg-orange-900/30', text: 'text-orange-600', kind: 'count', link: { format: 'cassette' } },
    { id: 'digital', label: 'media.digital', icon: 'fa-cloud', color: 'bg-cyan-100 dark:bg-cyan-900/30', text: 'text-cyan-600', kind: 'count', link: { format: 'digital' } },
    { id: 'artist', label: 'stats.top_artist_label', icon: 'fa-crown', color: 'bg-purple-100 dark:bg-purple-500/20', kind: 'top', link: { field: 'artist' } },
    { id: 'music_genre', label: 'stats.top_genre_label', icon: 'fa-music', color: 'bg-pink-100 dark:bg-pink-500/20', kind: 'top', link: { field: 'genre' } },
    { id: 'label', label: 'stats.top_label_label', icon: 'fa-building', color: 'bg-emerald-100 dark:bg-emerald-500/20', kind: 'top', link: { field: 'label' } }
  ],

  defaultCardFields: ['artist', 'format_type', 'variant_color'],
  // Size, speed and release type are how a record collection is browsed ("the 7\"
  // singles"), so they are in the filter bar from the start.
  defaultFilters: ['disc_size', 'speed', 'release_type', 'label', 'country', 'pressing_plant', 'mastering_studio', 'cutting_method'],
  cardFieldStyles: { format_type: 'pill', variant_color: 'dot' },

  // format_type comes from Discogs as a full descriptor ("Vinyl, LP, Album, Reissue").
  // The card only has room for what distinguishes this copy, and the media badge right
  // above already says vinyl or CD, so those words are dropped.
  cardFieldValue(name: string, item: any): string | null {
    if (name !== 'format_type' || !item.format_type) return null;
    const noise = ['vinyl', 'album', 'reissue', 'repress', 'cd', 'cassette'];
    const kept = String(item.format_type)
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => !noise.includes(s.toLowerCase()))
      .join(', ');
    // Nothing left means the value said no more than the badge above it, which is what a
    // hand-added record with the plain "Vinyl" default looks like. The line is dropped.
    return kept;
  },

  storedFields: {
    artist: { type: 'text', required: true },
    label: { type: 'text' },
    catalog_number: { type: 'text' },
    media_type: { type: 'text', values: ['vinyl', 'cd', 'cassette', 'digital'], default: 'vinyl' },
    format_type: { type: 'text', default: 'Vinyl' },
    variant_color: { type: 'text' },
    // What the record physically is, read from Discogs' format words (formatDetails.ts).
    disc_size: { type: 'text' },
    speed: { type: 'text' },
    release_type: { type: 'text' },
    disc_count: { type: 'number', min: 1 },
    // How and where it was made, from Discogs' companies, credits and identifiers
    // (pressing.ts). One runout row per inscription, the side it is on first.
    pressing_plant: { type: 'texts', default: [] },
    mastering_studio: { type: 'texts', default: [] },
    mastering_engineer: { type: 'texts', default: [] },
    rights_society: { type: 'texts', default: [] },
    runouts: {
      type: 'records',
      fields: {
        side: { type: 'text' }, inscription: { type: 'text' }, matrix: { type: 'text' }, cut_by: { type: 'text' },
        plant_code: { type: 'text' }, stamper: { type: 'text' }, notes: { type: 'text' }
      }
    },
    // DMM or lacquer, from the roles, notes and inscriptions that say so.
    cutting_method: { type: 'texts', default: [] },
    // What is known about how this pressing was made, apart from the owner's own notes.
    pressing_notes: { type: 'text', default: '' },
    // Before the condition of the copy (core/copyCondition.ts): read once by migrateItems,
    // which moves it into the sleeve part.
    sleeve_condition: { type: 'text', systemOnly: true },
    // Out of 5. No default: an album nobody rated has no rating, rather than a 0.
    user_rating: { type: 'number', min: 0, max: 5 },
    discogs_id: { type: 'number' },
    country: { type: 'text', default: '' },
    // Base Item fields, redeclared like the other native plugins do: the collection page
    // reads storedFields to know which taxonomies a type actually uses, and Discogs
    // fills all three.
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] },
    styles: { type: 'texts', default: [] },
    tracklist: {
      type: 'records',
      fields: {
        position: { type: 'text' },
        title: { type: 'text' },
        // Only when it is not the record's own: a compilation, a split, a guest.
        artist: { type: 'text' },
        duration: { type: 'text' },
        rating: { type: 'number', min: 0, max: 5 },
        tags: { type: 'texts' },
        notes: { type: 'text' },
        bpm: { type: 'number' },
        key: { type: 'text' },
        lyrics: { type: 'text' }
      }
    }
  },

  // A vinyl sold with the CD, a box with both.
  multipleFormats: true,
  formats: [
    { value: 'vinyl', label: 'media.vinyl', color: 'bg-green-600/90' },
    { value: 'cd', label: 'media.cd', color: 'bg-blue-600/90' },
    { value: 'cassette', label: 'media.cassette', color: 'bg-orange-600/90' },
    { value: 'digital', label: 'media.digital', color: 'bg-cyan-600/90' },
  ],

  // A 12" sleeve is the tallest thing most shelves hold, and the thinnest: it is the
  // 3mm this scale is anchored on. A jewel case is more than three times thicker and
  // barely a third as tall.
  spineSize: {
    vinyl: { thickness: 3, height: 315, shape: 'sleeve' },
    cd: { thickness: 10, height: 125, shape: 'jewel' },
    cassette: { thickness: 17, height: 109, shape: 'jewel' },
    digital: { thickness: 3, height: 125 }
  },

  // Field order drives the layout (2-column pairs):
  // album info (main) -> tracklist -> images -> storage/condition (metadata)
  formFields: [
    {
      name: 'title',
      label: 'confirm_vinyl.field_title',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'artist',
      label: 'confirm_vinyl.field_artist',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'year',
      label: 'confirm_vinyl.year_label',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.year'
    },
    {
      name: 'media_type',
      label: 'confirm_vinyl.field_media_type',
      type: 'radio-cards',
      options: [
        { value: 'vinyl', label: 'media.vinyl', icon: 'fa-record-vinyl' },
        { value: 'cd', label: 'media.cd', icon: 'fa-compact-disc' },
        { value: 'cassette', label: 'media.cassette', icon: 'fa-tape' },
        { value: 'digital', label: 'media.digital', icon: 'fa-cloud' }
      ],
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      default: 'vinyl'
    },
    {
      name: 'format_type',
      label: 'confirm_vinyl.field_format',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'variant_color',
      label: 'confirm_vinyl.field_edition',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main'
    },
    // The values are Discogs' own words, so what it sends lands on an option as is. A
    // stored value outside the list (an 11" disc) is kept and shown by the select.
    {
      name: 'disc_size',
      label: 'confirm_vinyl.field_disc_size',
      type: 'select',
      options: [{ value: '', label: 'common.not_specified' }, ...DISC_SIZES.map(v => ({ value: v, label: v }))],
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'speed',
      label: 'confirm_vinyl.field_speed',
      type: 'select',
      options: [{ value: '', label: 'common.not_specified' }, ...SPEEDS.map(v => ({ value: v, label: v }))],
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'release_type',
      label: 'confirm_vinyl.field_release_type',
      type: 'select',
      options: [{ value: '', label: 'common.not_specified' }, ...RELEASE_TYPES.map(v => ({ value: v, label: `release_types.${v.toLowerCase().replace('-', '_')}` }))],
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'disc_count',
      label: 'confirm_vinyl.field_disc_count',
      type: 'number',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    { name: 'pressing_plant', label: 'confirm_vinyl.field_pressing_plant', type: 'tags', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'mastering_studio', label: 'confirm_vinyl.field_mastering_studio', type: 'tags', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'mastering_engineer', label: 'confirm_vinyl.field_mastering_engineer', type: 'tags', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'rights_society', label: 'confirm_vinyl.field_rights_society', type: 'tags', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'cutting_method', label: 'confirm_vinyl.field_cutting_method', type: 'tags', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata', placeholder: 'DMM, Lacquer' },
    {
      name: 'runouts',
      label: 'confirm_vinyl.field_runouts',
      type: 'rows',
      columns: [
        { name: 'side', label: 'confirm_vinyl.runout_side' },
        { name: 'inscription', label: 'confirm_vinyl.runout_inscription' },
        { name: 'matrix', label: 'confirm_vinyl.runout_matrix' },
        { name: 'cut_by', label: 'confirm_vinyl.runout_cut_by' },
        { name: 'plant_code', label: 'confirm_vinyl.runout_plant_code' },
        { name: 'stamper', label: 'confirm_vinyl.runout_stamper' },
        { name: 'notes', label: 'confirm_vinyl.runout_notes' }
      ],
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata'
    },
    { name: 'pressing_notes', label: 'confirm_vinyl.field_pressing_notes', type: 'textarea', showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    {
      name: 'barcode',
      label: 'confirm_vinyl.barcode_label',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.barcode'
    },
    {
      name: 'quantity',
      label: 'confirm_vinyl.field_quantity',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      default: 1
    },
    {
      name: 'label',
      label: 'confirm_vinyl.label_label',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.label',
      showCondition: 'manual-only'
    },
    {
      name: 'catalog_number',
      label: 'confirm_vinyl.catalog_label',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.catalog_number',
      showCondition: 'manual-only'
    },
    {
      name: 'country',
      label: 'confirm_vinyl.country',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.country',
      showCondition: 'manual-only'
    },
    {
      name: 'tracklist',
      label: 'confirm_vinyl.tracklist_label',
      type: 'custom',
      partial: 'tracklist-editor',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'location',
      label: 'common.location',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.location'
    },
    {
      name: 'user_rating',
      label: 'confirm_vinyl.field_rating',
      type: 'number',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: '0 - 5'
    },
    {
      name: 'genres',
      label: 'confirm_vinyl.field_genres',
      type: 'tags',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.genres'
    },
    {
      name: 'styles',
      label: 'confirm_vinyl.field_styles',
      type: 'tags',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.styles'
    },
    {
      name: 'comments',
      label: 'confirm_vinyl.field_comments',
      type: 'textarea',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_vinyl.comments_placeholder',
      hint: 'confirm_vinyl.comments_hint'
    }
  ],

  sources: [discogs, itunes],
  searchFormPartial: 'search-form',
  // The advanced filters, handed back so a second search keeps them. format_filter takes
  // any Discogs format name, for the formats the three buttons do not cover (8-track,
  // MiniDisc, shellac...), and replaces the button's format in the Discogs query.
  searchFormFields: ['year', 'country', 'genre_filter', 'label_filter', 'format_filter'],
  imageSearchType: 'music',
  importers: musicImporters,
  apiRoutes: musicApiRoutes,

  settings: [
    { key: 'advancedCD', label: 'admin.advanced_cd', type: 'boolean', default: false, description: 'admin.advanced_cd_desc' }
  ],

  cardBadge(item: any, settings?: any) {
    const advancedCD = !!(settings?.pluginSettings?.music?.advancedCD);
    const fmt = (item.media_type || item.format || '').toLowerCase();
    if (advancedCD && fmt === 'cd' && item.format_type) {
      const ft = String(item.format_type).toLowerCase();
      if (ft.includes('sacd')) return { label: 'media.sacd', colorClass: 'bg-red-600/90' };
      if (ft.includes('cdr')) return { label: 'media.cdr', colorClass: 'bg-blue-600/90' };
    }
    const opt = this.formats.find((f: any) => f.value === fmt);
    return { label: opt ? opt.label : ('media.' + (fmt || 'vinyl')), colorClass: (opt && opt.color) || 'bg-gray-600/90' };
  },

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
      vinyl: countByFormat('vinyl'),
      cd: countByFormat('cd'),
      cassette: countByFormat('cassette'),
      digital: countByFormat('digital'),
      artist: getTop('artist'),
      music_genre: getTop('genre'),
      label: getTop('label'),
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      artist: obj.artist || 'Unknown',
      media_type: obj.media_type || 'vinyl',
      cover_image: obj.cover_image || '/ressources/logo.png',
      tracklist: obj.tracklist || [],
      label: obj.label || '',
      year: obj.year || '',
      format_type: obj.format_type || '',
      variant_color: obj.variant_color || '',
      location: obj.location || '',
      genre: obj.genre || '',
      quantity: obj.quantity || 1,
      country: obj.country || ''
    };
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const discogsId = data.discogs_id;
    const title = data.title;
    const artist = data.artist;
    const mediaType = data.media_type || 'vinyl';
    const variantColor = (data.variant_color || '').trim();

    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Music'),
      eq('media_type', mediaType),
      textOrUnset('variant_color', variantColor)
    );

    if (discogsId) {
      const item = await db.items.findOne(and(owned, eq('discogs_id', parseInt(discogsId))), { defaults: true });
      if (item) return item;
    }

    // An album already tied to another release is another pressing, not one more copy.
    return db.items.findOne(and(
      owned,
      discogsId ? blank('discogs_id') : null,
      ci('title', (title || '').trim()),
      ci('artist', (artist || '').trim())
    ), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    if (data.discogs_id) {
      matches.push(eq('discogs_id', parseInt(data.discogs_id)));
    }
    if (data.title && data.artist) {
      matches.push(and(ci('title', String(data.title).trim()), ci('artist', String(data.artist).trim())));
    }
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Music'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('kind', 'Music'),
      ne('_id', idOf(item._id)),
      eq('in_wishlist', false),
      ci('title', String(item.title ?? '')),
      ci('artist', String(item.artist ?? ''))
    ));
  },

  getManualDefaults() {
    return {
      title: '',
      artist: '',
      year: '',
      label: '',
      catalog_number: '',
      format_type: 'Vinyl',
      variant_color: '',
      tracklist: [],
      cover_image: '',
      discogs_id: '',
      country: '',
      genres: [],
      styles: [],
      barcode: '',
      media_type: 'vinyl',
      user_image: '',
      location: '',
      is_bootleg: false
    };
  },

  partialsPath: 'plugins/music/partials',

  detailZones: [
    { id: 'badge', partial: 'duration-pill' },
    { id: 'content', partial: 'tracklist-view' }
  ],

  async refreshItem(item: any, req: any): Promise<Record<string, any>> {
    const discogsId = item.discogs_id || req.body.discogsId;
    if (!discogsId) {
      throw new PermanentRefreshError("Discogs ID missing");
    }
    const token = process.env.DISCOGS_TOKEN;
    const url = `https://api.discogs.com/releases/${discogsId}?token=${token}`;
    const data = await fetchJson(url, { headers: { 'Authorization': `Discogs token=${token}`, 'User-Agent': 'DVinylApp/2.0' } });

    // Re-attach user-authored per-track fields (rating, tags, notes, bpm, key,
    // cached lyrics) onto the fresh Discogs tracklist. Match by position+title,
    // then title alone (Discogs sometimes renumbers positions), then position
    // alone (the user may have corrected a title locally).
    //
    // Each pass runs over the whole list before the next one starts, and an old track
    // is handed to one new track at most: two "Interlude"s renumbered by Discogs must not
    // both take the first one's data, nor its id.
    const userFields = ['rating', 'tags', 'notes', 'bpm', 'key', 'lyrics'];
    const norm = (s: any) => String(s || '').trim().toLowerCase();
    const oldTracks: any[] = (item.tracklist || []).map((t: any) => t.toObject ? t.toObject() : t);
    const freshTracks: any[] = tracklistOf(data);
    const claimed = new Set<any>();
    const matchOf: any[] = new Array(freshTracks.length).fill(null);
    const passes: ((t: any) => string)[] = [
      t => `${norm(t.position)}|${norm(t.title)}`,
      t => norm(t.title),
      t => norm(t.position)
    ];
    for (const keyOf of passes) {
      freshTracks.forEach((t, i) => {
        if (matchOf[i]) return;
        const key = keyOf(t);
        if (!key || key === '|') return;
        const old = oldTracks.find(o => !claimed.has(o) && keyOf(o) === key);
        if (old) {
          claimed.add(old);
          matchOf[i] = old;
        }
      });
    }
    const mergedTracklist = freshTracks.map((t: any, i: number) => {
      const old = matchOf[i];
      if (!old) return t;
      // The track keeps its id as well: a playlist points at it by that id, and a
      // fresh one on every refresh would silently empty every playlist holding it.
      const merged: any = { ...t, _id: old._id };
      // One typed by hand stays where Discogs names none.
      if (!merged.artist && old.artist) merged.artist = old.artist;
      for (const f of userFields) {
        if (old[f] !== undefined && old[f] !== null) merged[f] = old[f];
      }
      return merged;
    });

    const updateData: any = {
      genres: data.genres || [],
      styles: data.styles || [],
      tracklist: mergedTracklist
    };

    if (!item.barcode_locked) {
      let barcode = '';
      if (data.identifiers && data.identifiers.length > 0) {
        const barcodeObj = data.identifiers.find((id: any) => id.type === 'Barcode');
        if (barcodeObj) {
          barcode = barcodeObj.value.replace(/\s/g, '');
        }
      }
      if (barcode) updateData.barcode = barcode;
    }

    if ((!item.genre || item.genre === '') && data.genres && data.genres.length > 0) {
      updateData.genre = data.genres[0];
    }

    // The physical facts of the format this copy is: the one matching its media when the
    // release comes in several (a vinyl with a CD inside), else the first.
    const formats: any[] = data.formats || [];
    const media = String(item.media_type || 'vinyl').toLowerCase();
    const own = formats.find(f => mediaOfFormat(f?.name) === media) || formats[0];
    Object.assign(updateData, physicalForMedium(physicalFromDiscogs(own), media), pressingFromDiscogs(data));
    updateData.extra_formats = otherMediaFromDiscogs(formats, media);

    // Returned rather than written here: the caller writes it as a Music item, after
    // leaving out what the owner rewrote by hand (core/keptFields.ts).
    return updateData;
  },

  // Items from before the size, speed and release type were kept get them from the
  // format and edition lines they already store. Only fields never set are filled, so a
  // value the owner cleared stays cleared. A vinyl LP that names no size or speed is
  // 12" at 33 ⅓, as Discogs' rules have it (see physicalFrom). A label or an artist still
  // carrying the number Discogs gives homonyms ("ADA (6)") loses it, as new ones do; the
  // artist only on a record that came from Discogs. A field the owner rewrote by hand
  // (core/keptFields.ts) is left exactly as they wrote it.
  async migrateItems(): Promise<number> {
    await migrateSleeveSettings();
    const items = await db.items.find(eq('kind', 'Music'), {
      fields: ['media_type', 'format_type', 'variant_color', 'disc_size', 'speed', 'release_type', 'disc_count', 'label', 'artist', 'discogs_id', 'kept_fields', 'import_filled', 'sleeve_condition', 'condition']
    });
    const changes: { id: any; patch: any }[] = [];
    for (const item of items as any[]) {
      // A CD whose format line came from a vinyl result ("Vinyl, LP") is not given 12" at 33 1/3.
      const found: Record<string, any> = physicalForMedium(physicalFrom(wordsOf(item.format_type, item.variant_color)), item.media_type);
      const set: Record<string, any> = {};
      for (const [field, value] of Object.entries(found)) {
        if (item[field] === undefined || item[field] === null) set[field] = value;
      }
      if (typeof item.label === 'string' && /\s*\(\d+\)$/.test(item.label)) set.label = cleanName(item.label);
      if (item.discogs_id && typeof item.artist === 'string') {
        const artist = cleanArtists(item.artist);
        if (artist && artist !== item.artist) set.artist = artist;
      }
      // Words now read as format were filed as the edition before: moved back.
      const edition = wordsOf(item.variant_color);
      const kept = edition.filter(w => !STANDARD_FORMAT_TERMS.includes(w));
      if (kept.length !== edition.length) {
        set.variant_color = kept.join(', ');
        const format = wordsOf(item.format_type);
        set.format_type = [...format, ...edition.filter(w => STANDARD_FORMAT_TERMS.includes(w) && !format.includes(w))].join(', ');
      }
      const handWritten = new Set(Array.isArray(item.kept_fields) ? item.kept_fields : []);
      if (handWritten.has('variant_color') || handWritten.has('format_type')) {
        delete set.variant_color;
        delete set.format_type;
      }
      for (const field of handWritten) delete set[field as string];
      // The sleeve condition of before is the sleeve part of the copy's condition now
      // (core/copyCondition.ts). A grade the scale does not know stays where it was.
      const unset: string[] = [];
      if (typeof item.sleeve_condition === 'string' && item.sleeve_condition.trim()) {
        const grade = discogsGrade(item.sleeve_condition);
        if (grade) {
          const parts = Array.isArray(item.condition) ? item.condition.filter((c: any) => c && c.part !== 'sleeve') : [];
          const hasSleeve = Array.isArray(item.condition) && item.condition.some((c: any) => c && c.part === 'sleeve');
          if (!hasSleeve) set.condition = [...parts, { part: 'sleeve', grade }];
          unset.push('sleeve_condition');
        }
      } else if (item.sleeve_condition !== undefined) {
        unset.push('sleeve_condition');
      }
      // A sleeve an import graded, and its owner cleared since, stays cleared.
      if (Array.isArray(item.import_filled) && item.import_filled.includes('sleeve_condition')) {
        set.import_filled = item.import_filled.map((path: string) => (path === 'sleeve_condition' ? conditionPartField('sleeve') : path));
      }
      if (Object.keys(set).length > 0 || unset.length > 0) changes.push({ id: item._id, patch: unset.length ? { set, unset } : { set } });
    }
    if (changes.length > 0) await db.items.updateEach(changes);
    return changes.length;
  }
};

export default musicPlugin;
