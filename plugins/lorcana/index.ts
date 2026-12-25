import { PluginDefinition } from '../../core/types';
import { PermanentRefreshError, splitTagFields } from '../../core/helpers';
import { db } from '../../core/db';
import { and, ci, eq, idOf, ne, or, Filter } from '../../core/db/query';
import { LorcanaProvider, fetchLorcanaCard, normalizeCardType } from './lorcana';
import { CARD_CONDITIONS, CARD_CONDITION_ENUM, LORCANA_FORMATS } from './constants';

const lorcanaApi = new LorcanaProvider();

export const lorcanaPlugin: PluginDefinition = {
  id: 'lorcana',
  kind: 'Lorcana',
  label: 'media.lorcana',
  i18nKey: 'lorcana',
  order: 110,
  externalIdField: 'lorcana_card_id',
  externalIdIsEdition: true,
  creatorField: 'set_name',
  creatorSearchFields: ['set_name'],
  summaryField: { label: 'confirm_lorcana.set_name_label', field: 'set_name' },
  icon: 'wand-magic-sparkles',
  routePrefix: '/lorcana-card',
  collectionType: 'lorcana',
  aspectRatioClass: 'aspect-[5/7]',
  supportsBarcodeSearch: false,
  supportsCardScan: true,
  searchProvider: lorcanaApi,
  imageSearchType: 'lorcana',
  defaultCardFields: ['set_name', 'rarity'],

  imageSearchProvider: {
    async search(query: string): Promise<string[]> {
      const results = await lorcanaApi.search(query, { limit: 12 });
      return results.map(r => r.cover_image).filter(Boolean) as string[];
    }
  },

  fastAddOptions: [
    { value: 'lorcana', label: 'media.lorcana', icon: 'fa-wand-magic-sparkles', color: 'peer-checked:bg-sky-600', url: '/add-lorcana' }
  ],

  navbarShortcuts: [
    { id: 'lorcana', label: 'media.lorcana', url: '/collection?type=lorcana' }
  ],

  statsWidgets: [
    { id: 'lorcana_total', label: 'stats.lorcana_total_label', icon: 'fa-wand-magic-sparkles', color: 'bg-sky-100 dark:bg-sky-900/30', text: 'text-sky-600', kind: 'count', link: {} },
    { id: 'lorcana_set', label: 'stats.top_set_label', icon: 'fa-layer-group', color: 'bg-sky-100 dark:bg-sky-500/20', kind: 'top', link: { field: 'set_name' } },
    { id: 'lorcana_color', label: 'stats.top_color_label', icon: 'fa-palette', color: 'bg-purple-100 dark:bg-purple-500/20', kind: 'top', link: { field: 'ink_color' } }
  ],

  duplicateCheckFields: ['card_condition'],

  storedFields: {
    lorcana_card_id: { type: 'text', default: '' },
    set_name: { type: 'text', default: '' },
    ink_color: { type: 'text', default: '' },
    card_type: { type: 'text', values: LORCANA_FORMATS.map(f => f.value), default: 'Character' },
    cost: { type: 'number', default: 0 },
    lore: { type: 'number', default: 0 },
    strength: { type: 'number', default: 0 },
    willpower: { type: 'number', default: 0 },
    inkable: { type: 'boolean', default: false },
    classifications: { type: 'texts', default: [] },
    rarity: { type: 'text', default: '' },
    card_condition: { type: 'text', values: ['', ...CARD_CONDITION_ENUM], default: '' },
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] }
  },

  formats: LORCANA_FORMATS,

  formFields: [
    { name: 'title', label: 'confirm_lorcana.field_title', type: 'text', required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'main' },
    { name: 'set_name', label: 'confirm_lorcana.set_name_label', type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'main' },
    { name: 'card_type', label: 'confirm_lorcana.card_type_label', type: 'select',
      options: LORCANA_FORMATS.map(f => ({ value: f.value, label: f.label })),
      showIn: ['edit', 'confirm', 'manual'], group: 'main', default: 'Character' },
    { name: 'ink_color', label: 'confirm_lorcana.ink_color_label', type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'cost', label: 'confirm_lorcana.cost_label', type: 'number',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'lore', label: 'confirm_lorcana.lore_label', type: 'number',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'strength', label: 'confirm_lorcana.strength_label', type: 'number',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'willpower', label: 'confirm_lorcana.willpower_label', type: 'number',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'inkable', label: 'confirm_lorcana.inkable_label', type: 'boolean',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'classifications', label: 'confirm_lorcana.classifications_label', type: 'tags',
      showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'rarity', label: 'confirm_lorcana.rarity_label', type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'], group: 'metadata' },
    { name: 'card_condition', label: 'confirm_lorcana.condition_label', type: 'select',
      options: CARD_CONDITIONS, showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'barcode', label: 'confirm_lorcana.barcode_label', type: 'text',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'quantity', label: 'confirm_lorcana.quantity_label', type: 'number',
      showIn: ['edit', 'confirm', 'manual'], group: 'main', default: 1 },
    { name: 'comments', label: 'confirm_lorcana.comments_label', type: 'textarea',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata' },
    { name: 'location', label: 'common.location', type: 'text',
      showIn: ['edit', 'confirm', 'manual'], group: 'metadata', placeholder: 'placeholders.location' }
  ],

  normalizeForSave(data: Record<string, any>): void {
    splitTagFields(data, ['classifications']);
    const color = (data.ink_color || '').trim();
    data.genre = color;
    data.genres = color ? [color] : [];
  },

  cardBadge(item: any) {
    const opt = this.formats.find((f: any) => f.value === item.card_type);
    return { label: opt ? opt.label : 'media.lorcana', colorClass: (opt && opt.color) || 'bg-gray-600/90' };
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
          if (map[name] > topCount) { topCount = map[name]; topName = name; }
        }
      });
      return { name: topName, count: topCount };
    };
    return {
      lorcana_total: items.reduce((acc, i) => acc + qty(i), 0),
      lorcana_set: getTop('set_name'),
      lorcana_color: getTop('ink_color')
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      set_name: obj.set_name || 'Unknown',
      cover_image: obj.cover_image || '/ressources/logo.png',
      rarity: obj.rarity || '',
      card_type: obj.card_type || 'Character',
      ink_color: obj.ink_color || '',
      cost: obj.cost || 0,
      lore: obj.lore || 0,
      strength: obj.strength || 0,
      willpower: obj.willpower || 0,
      inkable: !!obj.inkable,
      classifications: obj.classifications || [],
      card_condition: obj.card_condition || '',
      quantity: obj.quantity || 1,
      location: obj.location || ''
    };
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Lorcana'),
      eq('card_condition', String(data.card_condition || ''))
    );

    // A card picked from the Lorcana API is that exact printing: another one sharing its name
    // and set (an alternate art, a promo) is a different card, never a second copy.
    const cardId = String(data.lorcana_card_id || '').trim();
    if (cardId) return db.items.findOne(and(owned, eq('lorcana_card_id', cardId)), { defaults: true });

    const matchSet = String(data.set_name || '').trim();
    return db.items.findOne(and(
      owned,
      ci('title', String(data.title || '').trim()),
      matchSet ? ci('set_name', matchSet) : null
    ), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    const cardId = String(data.lorcana_card_id || '').trim();
    if (cardId) matches.push(eq('lorcana_card_id', cardId));
    const title = String(data.title || '').trim();
    if (title) matches.push(ci('title', title));
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Lorcana'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    if (!item) return [];
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('in_wishlist', false),
      eq('kind', 'Lorcana'),
      ne('_id', idOf(item._id)),
      ci('title', String(item.title ?? ''))
    ));
  },

  getManualDefaults(): Record<string, any> {
    return {
      title: '', set_name: '', card_type: 'Character', ink_color: '', cost: 0,
      lore: 0, strength: 0, willpower: 0, inkable: false, classifications: [],
      rarity: '', card_condition: '', barcode: '', quantity: 1, comments: '',
      location: '', cover_image: '/ressources/logo.png'
    };
  },

  async refreshItem(item: any): Promise<Record<string, any>> {
    if (!item.lorcana_card_id) {
      throw new PermanentRefreshError('No Lorcana card id to refresh');
    }
    const card = await fetchLorcanaCard(item.lorcana_card_id);
    const color = card.Color || item.ink_color;
    return {
      set_name: card.Set_Name || item.set_name,
      rarity: card.Rarity || item.rarity,
      card_type: card.Type ? normalizeCardType(card.Type) : item.card_type,
      ink_color: color,
      genre: color,
      genres: color ? [color] : item.genres,
      cost: card.Cost ?? item.cost,
      lore: card.Lore ?? item.lore,
      strength: card.Strength ?? item.strength,
      willpower: card.Willpower ?? item.willpower,
      inkable: card.Inkable ?? item.inkable,
      cover_image: card.Image || item.cover_image
    };
  }
};

export default lorcanaPlugin;
