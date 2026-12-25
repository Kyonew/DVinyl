import { SearchProvider, SearchOptions, SearchResult, ConfirmData } from '../../core/types';
import { fetchJson, fuzzyCardSearch } from '../../core/helpers';
import { baseLanguage } from '../../core/metadataLanguage';

const cardsUrl = (language: string) => `https://api.tcgdex.net/v2/${language}/cards`;

// The languages TCGdex holds cards in, as it spells them. Asking for any other is a 404.
const TCGDEX_LANGUAGES = new Set([
  'en', 'fr', 'es', 'es-mx', 'it', 'pt', 'pt-br', 'de', 'ja', 'ko', 'zh-tw', 'zh-cn', 'id', 'th'
]);

/**
 * Where to look for a card, best first: the language asked, the plain one behind a
 * regional one ('pt-BR' has few cards of its own), then English, the fullest catalogue.
 * A card keeps one id across languages, but not every card exists in each.
 */
export function tcgdexLanguages(language?: string): string[] {
  const wanted = [String(language || '').toLowerCase(), baseLanguage(language)];
  return [...new Set([...wanted.filter(code => TCGDEX_LANGUAGES.has(code)), 'en'])];
}

export interface TcgdexPriceVariant {
  type: string; // 'normal' | 'reverse' | 'holo' | ...
  pricing?: {
    tcgplayer?: { unit: string; updated: string; [variantKey: string]: any };
    cardmarket?: { unit: string; updated: string; avg?: number; [key: string]: any };
  };
}

export interface TcgdexCard {
  id: string;
  localId: string;
  name: string;
  image?: string;
  category?: string; // translated: see cardCategory()
  rarity?: string;
  illustrator?: string;
  hp?: number;
  types?: string[];
  set?: { id: string; name: string };
  variants_detailed?: TcgdexPriceVariant[];
}

interface TcgdexCardBrief {
  id: string;
  localId: string;
  name: string;
  image?: string;
}

/** TCGdex image URLs carry no extension; a quality+format suffix must be appended. */
function coverImageUrl(rawImage?: string): string {
  return rawImage ? `${rawImage}/high.webp` : '';
}

/** A name as it is compared: no accents, case or punctuation ("Salamèche" is "salameche"). */
function foldName(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** TCGdex translates the category ("Dresseur", "Énergie"); the plugin stores the English one. */
export function cardCategory(category?: string): 'Pokemon' | 'Trainer' | 'Energy' {
  const folded = foldName(category || 'Pokemon');
  if (folded.startsWith('pokemon')) return 'Pokemon';
  return folded.startsWith('energ') ? 'Energy' : 'Trainer';
}

/** Fills in the English picture of the translated cards that have none, in one request. */
async function withEnglishImages<T extends TcgdexCardBrief>(cards: T[]): Promise<T[]> {
  const bare = cards.filter(card => !card.image).map(card => card.id);
  if (bare.length === 0) return cards;
  try {
    const english: TcgdexCardBrief[] = await fetchJson(`${cardsUrl('en')}?id=eq:${bare.map(encodeURIComponent).join('|')}`);
    const images = new Map(english.map(card => [card.id, card.image]));
    return cards.map(card => (card.image ? card : { ...card, image: images.get(card.id) }));
  } catch {
    // A missing picture is no reason to lose the cards.
    return cards;
  }
}

/** A card in the first of `languages` that has it. */
export async function fetchTcgdexCard(id: string, languages: string[] = ['en']): Promise<TcgdexCard> {
  for (const [index, language] of languages.entries()) {
    try {
      const card: TcgdexCard = await fetchJson(`${cardsUrl(language)}/${encodeURIComponent(id)}`);
      return language === 'en' ? card : (await withEnglishImages([card]))[0]!;
    } catch (err: any) {
      if (err?.status !== 404 || index === languages.length - 1) throw err;
    }
  }
  throw new Error('No language to read the card in');
}

/**
 * Whether a title is the name TCGdex gives a card in any of its languages, rather than
 * words its owner chose. English is asked first: it is what cards were stored in before
 * the language could be chosen.
 */
export async function isCardName(id: string, title: string): Promise<boolean> {
  const named = async (language: string) => {
    try {
      const card: TcgdexCard = await fetchJson(`${cardsUrl(language)}/${encodeURIComponent(id)}`);
      return String(card.name || '').trim() === title.trim();
    } catch (err: any) {
      if (err?.status === 404) return false;
      throw err;
    }
  };
  if (await named('en')) return true;
  const others = [...TCGDEX_LANGUAGES].filter(language => language !== 'en');
  return (await Promise.all(others.map(named))).includes(true);
}

const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
// Past this, the search goes on in English rather than keep the reader waiting.
const CATALOGUE_TIMEOUT_MS = 15 * 1000;

export class TcgdexProvider implements SearchProvider {
  name = 'TCGdex';

  private catalogues = new Map<string, { at: number; cards: Promise<{ card: TcgdexCardBrief; name: string }[]> }>();

  /**
   * Every card of a language, read once a day. TCGdex's own name filter takes accents
   * literally: "salameche" finds nothing and "evoli" one Évoli in ten, and a fifth of the
   * French names carry one. The whole list is a 2 MB answer, so it is kept.
   */
  private catalogue(language: string): Promise<{ card: TcgdexCardBrief; name: string }[]> {
    const known = this.catalogues.get(language);
    if (known && Date.now() - known.at < CATALOGUE_TTL_MS) return known.cards;
    const cards = fetchJson(cardsUrl(language), { signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS) })
      .then((rows: TcgdexCardBrief[]) => rows.map(card => ({ card, name: foldName(card.name) })));
    this.catalogues.set(language, { at: Date.now(), cards });
    cards.catch(() => this.catalogues.delete(language));
    return cards;
  }

  async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
    const limit = options.limit || 25;
    const wanted = foldName(query);
    for (const language of tcgdexLanguages(options.language)) {
      if (language === 'en' || !wanted) break;
      // A list that cannot be read leaves the next language to answer, English included.
      const cards = await this.catalogue(language).catch(err => {
        console.warn(`[TCGdex] The "${language}" card list could not be read:`, err.message);
        return [];
      });
      const found = cards.filter(({ name }) => name.includes(wanted)).slice(0, limit);
      if (found.length > 0) return this.toResults(await withEnglishImages(found.map(({ card }) => card)));
    }
    return this.toResults(await this.searchEnglish(query, limit));
  }

  private async searchEnglish(query: string, limit: number): Promise<TcgdexCardBrief[]> {
    // Without pagination params TCGdex returns EVERY match - 1.4 MB for the single-letter
    // query "a" - just to show 25 rows. Its `pagination:` params cut that to a few hundred
    // bytes (verified live). The slice() below is now redundant but kept as a guard in
    // case the API ever ignores the cap.
    const fetchRows = (q: string): Promise<TcgdexCardBrief[]> => fetchJson(
      `${cardsUrl('en')}?name=like:${encodeURIComponent(q)}&pagination:page=1&pagination:itemsPerPage=${limit}`
    );
    const results = await fuzzyCardSearch(query, fetchRows, card => card.name);
    return (results || []).slice(0, limit);
  }

  private toResults(cards: TcgdexCardBrief[]): SearchResult[] {
    // TCGdex's list endpoint returns only id/localId/name/image (no set info), unlike
    // Discogs/Rebrickable whose search endpoints already carry a creator field. The
    // creator column stays blank at this stage; getDetails() fills in set_name once a
    // result is picked, matching the CardBrief/Card split TCGdex's own API makes.
    return cards.map(card => ({
      id: card.id,
      title: card.name,
      creator: '',
      cover_image: coverImageUrl(card.image)
    }));
  }

  async getDetails(id: string, options?: SearchOptions): Promise<ConfirmData> {
    const card = await fetchTcgdexCard(id, tcgdexLanguages(options?.language));
    return {
      title: card.name,
      creator: card.set?.name || '',
      cover_image: coverImageUrl(card.image),
      pokemon_card_id: card.id,
      set_name: card.set?.name || '',
      card_number: card.localId || '',
      category: cardCategory(card.category),
      rarity: card.rarity || '',
      artist: card.illustrator || '',
      hp: card.hp || 0,
      types: card.types || []
    };
  }
}
