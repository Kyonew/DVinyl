import { PluginDefinition } from '../../core/types';
import { sourceFromProvider } from '../../core/sources';
import { db } from '../../core/db';
import { and, blank, ci, eq, idOf, isIn, ne, or, Filter } from '../../core/db/query';
import { RebrickableProvider } from './rebrickable';
import { themeBadgeColor } from './constants';

const rebrickable = new RebrickableProvider();

// The database this plugin has always searched. The migration attributes every item
// saved before sources existed to this id, so it must never change.
const rebrickableSource = sourceFromProvider(rebrickable, {
  id: 'rebrickable',
  requiredEnvKeys: ['REBRICKABLE_API_KEY'],
  itemUrl: (id: string) => `https://rebrickable.com/sets/${id}/`,
  searchImages: (query: string) => rebrickable.searchImages(query)
});

// Rebrickable numbers the versions of a set: "60004-1" is the "60004" printed on the box.
const bareSetNumber = (setNum: string) => setNum.replace(/-1$/, '');
const sameSetNumber = (setNum: string) => isIn('set_num', [bareSetNumber(setNum), `${bareSetNumber(setNum)}-1`]);

export const legoPlugin: PluginDefinition = {
  id: 'lego',
  kind: 'Lego',
  label: 'media.lego',
  i18nKey: 'lego',
  order: 50,
  externalIdField: 'set_num',
  externalIdIsEdition: true,
  normalizeEditionId: bareSetNumber,
  creatorField: 'theme',
  // The parts of a copy, rated apart (core/copyCondition.ts).
  conditionParts: [
    { id: 'pieces', label: 'condition.part_pieces', icon: 'brick' },
    { id: 'instructions', label: 'condition.part_instructions', icon: 'manual' },
    { id: 'box', label: 'condition.part_box', icon: 'box' }
  ],
  creatorSearchFields: ['theme'],
  extraSearchFields: ['set_num'],
  summaryField: { label: 'confirm_lego.theme_label', field: 'theme' },
  externalLink(item: any) {
    if (item.rebrickable_url) return { label: 'Rebrickable', url: item.rebrickable_url };
    return item.set_num ? { label: 'Rebrickable', url: `https://rebrickable.com/sets/${item.set_num}/` } : null;
  },
  icon: 'cubes',
  routePrefix: '/lego',
  // Rebrickable allows about one request per second and each set reads both its
  // details and minifig count; keep a clear gap between sets as well.
  bulkRefreshDelayMs: 2000,
  collectionType: 'lego',
  sources: [rebrickableSource],
  imageSearchType: 'lego',
  duplicateCheckFields: ['format'],
  aspectRatioClass: 'aspect-square',
  partialsPath: 'plugins/lego/partials',
  detailZones: [
    { id: 'badge', partial: 'lego-status.ejs' },
    { id: 'sidebar', partial: 'status-blocks.ejs' }
  ],

  fastAddOptions: [
    { value: 'lego', label: 'media.lego', icon: 'fa-cubes', color: 'peer-checked:bg-red-600', url: '/add-lego' }
  ],


  navbarShortcuts: [
    { id: 'lego', label: 'media.legos', url: '/collection?type=lego' },
    { id: 'lego_sealed', label: 'confirm_lego.cond_sealed', url: '/collection?type=lego&format=sealed' },
    { id: 'lego_built', label: 'confirm_lego.cond_built', url: '/collection?type=lego&format=built' },
    { id: 'lego_starwars', label: 'Star Wars', url: '/collection?type=lego&genre=Star%20Wars' },
    { id: 'lego_technic', label: 'Technic', url: '/collection?type=lego&genre=Technic' },
    { id: 'lego_city', label: 'City', url: '/collection?type=lego&genre=City' },
    { id: 'lego_creator', label: 'Creator', url: '/collection?type=lego&genre=Creator' }
  ],

  statsWidgets: [
    { id: 'lego_total', label: 'stats.lego_total_label', icon: 'fa-cubes', color: 'bg-red-100 dark:bg-red-900/30', text: 'text-red-600', kind: 'count', link: {} },
    { id: 'lego_pieces', label: 'stats.lego_pieces_label', icon: 'fa-puzzle-piece', color: 'bg-amber-100 dark:bg-amber-900/30', text: 'text-amber-600', kind: 'count' },
    { id: 'lego_minifigs', label: 'stats.lego_minifigs_label', icon: 'fa-person', color: 'bg-yellow-100 dark:bg-yellow-900/30', text: 'text-yellow-600', kind: 'count' },
    { id: 'lego_sealed', label: 'stats.lego_sealed_label', icon: 'fa-box', color: 'bg-emerald-100 dark:bg-emerald-900/30', text: 'text-emerald-600', kind: 'count', link: { format: 'sealed' } },
    { id: 'lego_theme', label: 'stats.top_theme_label', icon: 'fa-layer-group', color: 'bg-sky-100 dark:bg-sky-500/20', kind: 'top', link: { field: 'theme' } }
  ],

  defaultCardFields: ['theme'],

  storedFields: {
    set_num: { type: 'text', default: '' },
    theme: { type: 'text', default: '' },
    pieces: { type: 'number', default: 0 },
    minifigs: { type: 'number', default: 0 },
    rebrickable_url: { type: 'text', default: '' },
    format: { type: 'text', values: ['sealed', 'built', 'dismantled', 'incomplete'], default: 'built' },
    user_rating: { type: 'number', min: 0, max: 5, default: 0 },
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] },
    styles: { type: 'texts', default: [] },
    description: { type: 'text', default: '' }
  },

  // Physical condition of the boxed set (drives the filter chips); the card badge
  // shows the LEGO theme instead (see cardBadge).
  formats: [
    { value: 'sealed', label: 'confirm_lego.cond_sealed', color: 'bg-emerald-600/90' },
    { value: 'built', label: 'confirm_lego.cond_built', color: 'bg-sky-600/90' },
    { value: 'dismantled', label: 'confirm_lego.cond_dismantled', color: 'bg-amber-600/90' },
    { value: 'incomplete', label: 'confirm_lego.cond_incomplete', color: 'bg-red-600/90' }
  ],

  // Sets are shelved as boxes, and their formats describe a condition rather than a
  // size, so what changes here is what the state implies: a sealed box keeps its shop
  // proportions, a built model stands as its own object, a dismantled one is a bag.
  spineSize: {
    sealed: { thickness: 60, height: 260, shape: 'box' },
    built: { thickness: 90, height: 200, shape: 'box' },
    dismantled: { thickness: 70, height: 150, shape: 'box' },
    incomplete: { thickness: 70, height: 150, shape: 'box' }
  },

  formFields: [
    {
      name: 'title',
      label: 'confirm_lego.field_title',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'set_num',
      label: 'confirm_lego.field_set_num',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.lego_set_num'
    },
    {
      name: 'theme',
      label: 'confirm_lego.field_theme',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'year',
      label: 'confirm_lego.field_year',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main',
      placeholder: 'placeholders.year'
    },
    {
      name: 'pieces',
      label: 'confirm_lego.field_pieces',
      type: 'number',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'minifigs',
      label: 'confirm_lego.field_minifigs',
      type: 'number',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata'
    },
    {
      name: 'format',
      label: 'confirm_lego.field_format',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      options: [
        { value: 'sealed', label: 'confirm_lego.cond_sealed' },
        { value: 'built', label: 'confirm_lego.cond_built' },
        { value: 'dismantled', label: 'confirm_lego.cond_dismantled' },
        { value: 'incomplete', label: 'confirm_lego.cond_incomplete' }
      ]
    },
    {
      name: 'barcode',
      label: 'confirm_lego.field_barcode',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'EAN...'
    },
    {
      name: 'quantity',
      label: 'confirm_lego.field_quantity',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main'
    },
    {
      name: 'user_rating',
      label: 'confirm_lego.field_rating',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: 4'
    },
    {
      name: 'comments',
      label: 'confirm_lego.field_comments',
      type: 'textarea',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_lego.comments_placeholder'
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
    const theme = item.theme || 'LEGO';
    return { label: theme, colorClass: themeBadgeColor(theme) };
  },

  // The theme is mirrored into genre/genres so the generic genre filter and the
  // theme-based navbar shortcuts work without a dedicated filter mechanism.
  normalizeForSave(data: Record<string, any>): void {
    const theme = (data.theme || '').trim();
    data.genre = theme;
    data.genres = theme ? [theme] : [];
  },

  getStats(items: any[]): Record<string, any> {
    const qty = (i: any) => Number(i.quantity || 1);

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
      lego_total: items.reduce((acc, i) => acc + qty(i), 0),
      lego_pieces: items.reduce((acc, i) => acc + Number(i.pieces || 0) * qty(i), 0),
      lego_minifigs: items.reduce((acc, i) => acc + Number(i.minifigs || 0) * qty(i), 0),
      lego_sealed: items.filter(i => (i.format || '') === 'sealed').reduce((acc, i) => acc + qty(i), 0),
      lego_theme: getTop('theme')
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      theme: obj.theme || 'Unknown',
      cover_image: obj.cover_image || '/ressources/logo.png',
      year: obj.year || '',
      pieces: obj.pieces || 0,
      minifigs: obj.minifigs || 0,
      set_num: obj.set_num || '',
      format: obj.format || 'built',
      user_rating: obj.user_rating || 0,
      location: obj.location || '',
      quantity: obj.quantity || 1
    };
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const setNum = (data.set_num || '').trim();
    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Lego'),
      eq('format', data.format || 'built')
    );

    if (setNum) {
      const item = await db.items.findOne(and(owned, sameSetNumber(setNum)), { defaults: true });
      if (item) return item;
    }

    const matchTheme = (data.theme || data.creator || '').trim();
    // A set already holding another number is another set, whatever name they share.
    return db.items.findOne(and(
      owned,
      setNum ? blank('set_num') : null,
      ci('title', (data.title || '').trim()),
      matchTheme ? ci('theme', matchTheme) : null
    ), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    const setNum = (data.set_num || '').trim();
    if (setNum) matches.push(sameSetNumber(setNum));
    const title = (data.title || '').trim();
    if (title) matches.push(ci('title', title));
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Lego'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    if (!item) return [];
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('in_wishlist', false),
      eq('kind', 'Lego'),
      ne('_id', idOf(item._id)),
      or(item.set_num ? eq('set_num', item.set_num) : null, ci('title', String(item.title ?? '')))
    ));
  },

  getManualDefaults(): Record<string, any> {
    return {
      title: '',
      set_num: '',
      theme: '',
      year: '',
      pieces: 0,
      minifigs: 0,
      format: 'built',
      barcode: '',
      quantity: 1,
      user_rating: 0,
      comments: '',
      location: '',
      cover_image: '/ressources/logo.png',
      user_image: ''
    };
  },

  mergeRefresh(item: any, details: any): Record<string, any> {
    return {
      cover_image: details.cover_image || item.cover_image,
      theme: details.theme || item.theme,
      genre: details.theme || item.genre,
      genres: details.theme ? [details.theme] : item.genres,
      year: details.year || item.year,
      pieces: details.pieces || item.pieces,
      minifigs: details.minifigs != null ? details.minifigs : item.minifigs,
      rebrickable_url: details.rebrickable_url || item.rebrickable_url
    };
  }
};

export default legoPlugin;
