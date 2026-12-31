import { PluginDefinition } from '../../core/types';
import { sourceFromProvider } from '../../core/sources';
import { OpenLibraryProvider } from './openLibrary';
import { HardcoverProvider, normalizeIsbn, editionsQuery, preferPickedEdition } from './hardcover';
import { hardcoverNotFoundAction } from './notFoundAction';
import { booksImporters } from './importers';
import { escapeRegExp, fetchJson, PermanentRefreshError } from '../../core/helpers';
import { db } from '../../core/db';
import { and, ci, eq, idOf, ne, or, Filter } from '../../core/db/query';

const hardcoverProvider = new HardcoverProvider();

// The database this plugin has always searched, and the id stored on every item it fills
// in, so it must never change.
//
// Hardcover is looked up by its numeric book id, which is what an item added through it
// records as `source_id`. Books saved before sources existed only kept the slug
// (hardcover_slug), which that lookup does not accept, so there is no older field to
// credit them from: they keep no pair until refreshItem finds them by slug and records
// the id it gets back. No itemUrl either: Hardcover's pages are addressed by slug, and externalLink
// already links every book that has one.
const hardcover = sourceFromProvider(hardcoverProvider, {
  id: 'hardcover',
  requiredEnvKeys: ['HARDCOVER_API_KEY'],
  legacyIdField: null,
  // A bare ISBN-10 or ISBN-13 is searched as an edition lookup, never as text (see
  // HardcoverProvider.search), so a single hit is that book.
  exactQuery: (query: string) => normalizeIsbn(query) !== '',
  notFoundAction: hardcoverNotFoundAction
});

// Covers, and a search of its own for the books Hardcover does not know (see
// OpenLibraryProvider). Needs no key, so the picker and the search keep working on an
// instance that never configured Hardcover at all. Its id predates the search side, when
// it only fed the image picker, and stays: collections store it in their source order.
const openLibrary = sourceFromProvider(new OpenLibraryProvider(), {
  id: 'openlibrary',
  legacyIdField: null,
  exactQuery: (query: string) => normalizeIsbn(query) !== '',
  itemUrl: (externalId: string) => /^OL\d+M$/.test(externalId) ? `https://openlibrary.org/books/${externalId}` : null,
  async searchImages(query: string): Promise<string[]> {
    const data = await fetchJson(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=10`,
      { headers: { 'User-Agent': 'DVinylApp/2.0' }, signal: AbortSignal.timeout(10000) }
    );
    return (data.docs || [])
      .filter((doc: any) => doc.cover_i)
      .map((doc: any) => `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`);
  }
});

export const booksPlugin: PluginDefinition = {
  id: 'books',
  kind: 'Book',
  label: 'media.books',
  i18nKey: 'book',
  order: 20,
  externalIdField: 'hardcover_slug',
  creatorSearchFields: ['publisher'],
  summaryField: { label: 'confirm_book.publisher_label', field: 'publisher' },
  externalLink(item: any) {
    if (item.hardcover_slug) return { label: 'Hardcover', url: `https://hardcover.app/books/${item.hardcover_slug}` };
    if (item.source === 'openlibrary' && /^OL\d+M$/.test(String(item.source_id || ''))) {
      return { label: 'Open Library', url: `https://openlibrary.org/books/${item.source_id}` };
    }
    return null;
  },
  icon: 'book',
  routePrefix: '/book',
  collectionType: 'books',
  creatorField: 'author',
  // The parts of a copy, rated apart (core/copyCondition.ts).
  conditionParts: [
    { id: 'book', label: 'condition.part_book', icon: 'book' },
    { id: 'jacket', label: 'condition.part_jacket', icon: 'jacket' }
  ],
  extraSearchFields: ['isbn', 'publisher', 'series', 'contents.title', 'contents.author'],
  sortOptions: [{ key: 'series', label: 'confirm_book.field_series', fields: ['series', 'volume'] }],
  supportsBarcodeSearch: false,
  sources: [hardcover, openLibrary],
  imageSearchType: 'book',
  importers: booksImporters,
  duplicateCheckFields: ['format'],
  backfillFields: ['isbn'],
  copyDropFields: ['isbn'],
  partialsPath: 'plugins/books/partials',
  aspectRatioClass: 'aspect-[2/3]',
  detailZones: [
    { id: 'badge', partial: 'reading-status.ejs' },
    { id: 'sidebar', partial: 'status-blocks.ejs' }
  ],

  settings: [
    {
      key: 'hardcoverUpsert',
      label: 'admin.hardcover_upsert',
      type: 'boolean',
      default: false,
      description: 'admin.hardcover_upsert_desc'
    }
  ],

  fastAddOptions: [
    { value: 'book', label: 'media.books', icon: 'fa-book', color: 'peer-checked:bg-amber-600', url: '/add-books' }
  ],


  navbarShortcuts: [
    { id: 'books', label: 'media.books', url: '/collection?type=books' },
    { id: 'book_hardcover', label: 'media.hardcover', url: '/collection?type=books&format=hardcover' },
    { id: 'book_paperback', label: 'media.paperback', url: '/collection?type=books&format=paperback' },
    { id: 'book_manga', label: 'media.manga', url: '/collection?type=books&format=manga' },
    { id: 'book_comic', label: 'media.comic', url: '/collection?type=books&format=comic' },
    { id: 'book_graphic_novel', label: 'media.graphic_novel', url: '/collection?type=books&format=graphic_novel' },
    { id: 'book_digital', label: 'media.digital', url: '/collection?type=books&format=digital' }
  ],

  statsWidgets: [
    { id: 'book_total', label: 'stats.books_total_label', icon: 'fa-book', color: 'bg-purple-100 dark:bg-purple-900/30', text: 'text-purple-600', kind: 'count', link: {} },
    { id: 'book_hardcover', label: 'media.hardcover_pl', icon: 'fa-book-atlas', color: 'bg-violet-100 dark:bg-violet-900/30', text: 'text-violet-600', kind: 'count', link: { format: 'hardcover' } },
    { id: 'book_paperback', label: 'media.paperback_pl', icon: 'fa-book-journal-whills', color: 'bg-fuchsia-100 dark:bg-fuchsia-900/30', text: 'text-fuchsia-600', kind: 'count', link: { format: 'paperback' } },
    { id: 'book_manga', label: 'media.mangas', icon: 'fa-book-open', color: 'bg-pink-100 dark:bg-pink-900/30', text: 'text-pink-600', kind: 'count', link: { format: 'manga' } },
    { id: 'book_comic', label: 'media.comics', icon: 'fa-mask', color: 'bg-indigo-100 dark:bg-indigo-900/30', text: 'text-indigo-600', kind: 'count', link: { format: 'comic' } },
    { id: 'book_digital', label: 'media.digital', icon: 'fa-cloud', color: 'bg-cyan-100 dark:bg-cyan-900/30', text: 'text-cyan-600', kind: 'count', link: { format: 'digital' } },
    { id: 'author', label: 'stats.top_author_label', icon: 'fa-pen-nib', color: 'bg-amber-100 dark:bg-amber-500/20', kind: 'top', link: { field: 'author' } },
    { id: 'publisher', label: 'stats.top_publisher_label', icon: 'fa-book-open', color: 'bg-orange-100 dark:bg-orange-500/20', kind: 'top', link: { field: 'publisher' } }
  ],

  defaultCardFields: ['author'],

  storedFields: {
    author: { type: 'text', required: true },
    hardcover_slug: { type: 'text', default: '' },
    publisher: { type: 'text' },
    isbn: { type: 'text' },
    pages: { type: 'number' },
    language: { type: 'text' },
    format: {
      type: 'text',
      values: ['hardcover', 'paperback', 'manga', 'comic', 'graphic_novel', 'digital'],
      default: 'paperback'
    },
    series: { type: 'text' },
    volume: { type: 'number' },
    readingStatus: { type: 'text', values: ['to_read', 'reading', 'read'], default: 'to_read' },
    rating: { type: 'number', min: 0, max: 5, default: 0 },
    genre: { type: 'text', default: '' },
    genres: { type: 'texts', default: [] },
    styles: { type: 'texts', default: [] },
    description: { type: 'text', default: '' },
    // The stories of a collection or an anthology, typed in by hand: no source lists them.
    contents: {
      type: 'records',
      fields: { title: { type: 'text' }, author: { type: 'text' }, pages: { type: 'text' } }
    }
  },

  formats: [
    { value: 'paperback', label: 'format.paperback', color: 'bg-amber-600/90' },
    { value: 'hardcover', label: 'format.hardcover', color: 'bg-purple-600/90' },
    { value: 'manga', label: 'format.manga', color: 'bg-pink-600/90' },
    { value: 'comic', label: 'format.comic', color: 'bg-indigo-600/90' },
    { value: 'graphic_novel', label: 'format.graphic_novel', color: 'bg-violet-600/90' },
    { value: 'digital', label: 'format.digital', color: 'bg-cyan-600/90' }
  ],

  // Book thickness is really a property of the page count, which nothing here records,
  // so these are the usual proportions of each kind rather than a measurement. A comic
  // is the giveaway: almost nothing thick, and taller than everything around it.
  spineSize: {
    paperback: { thickness: 15, height: 195, shape: 'book' },
    hardcover: { thickness: 25, height: 240, shape: 'book' },
    manga: { thickness: 13, height: 180, shape: 'book' },
    comic: { thickness: 5, height: 260, shape: 'sleeve' },
    graphic_novel: { thickness: 15, height: 255, shape: 'book' },
    digital: { thickness: 5, height: 195 }
  },

  formFields: [
    {
      name: 'title',
      label: 'confirm_book.field_title',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    {
      name: 'author',
      label: 'confirm_book.field_author',
      type: 'text',
      required: true,
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'main'
    },
    // Offered only on the API-sourced confirm page (edition-picker.ejs no-ops without
    // item.editions, which only getDetails() ever sets), between the main fields and
    // the metadata group it live-updates (publisher, year, ISBN, pages, language).
    {
      name: 'edition',
      label: 'confirm_book.field_edition',
      type: 'custom',
      partial: 'edition-picker',
      showIn: ['confirm'],
      group: 'main'
    },
    {
      name: 'publisher',
      label: 'confirm_book.field_publisher',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.publisher'
    },
    {
      name: 'year',
      label: 'confirm_book.field_year',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'placeholders.year'
    },
    {
      name: 'barcode',
      label: 'confirm_book.field_isbn',
      type: 'text',
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata',
      placeholder: 'ISBN...'
    },
    {
      name: 'format',
      label: 'confirm_book.field_format',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main',
      options: [
        { value: 'paperback', label: 'format.paperback' },
        { value: 'hardcover', label: 'format.hardcover' },
        { value: 'manga', label: 'format.manga' },
        { value: 'comic', label: 'format.comic' },
        { value: 'graphic_novel', label: 'format.graphic_novel' },
        { value: 'digital', label: 'format.digital' }
      ]
    },
    {
      name: 'quantity',
      label: 'confirm_vinyl.field_quantity',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'main'
    },
    {
      name: 'pages',
      label: 'confirm_book.field_pages',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata'
    },
    {
      name: 'language',
      label: 'confirm_book.field_language',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: fr, en'
    },
    {
      name: 'series',
      label: 'confirm_book.field_series',
      type: 'text',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: Harry Potter'
    },
    {
      name: 'volume',
      label: 'confirm_book.field_volume',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Numéro'
    },
    {
      name: 'readingStatus',
      label: 'confirm_book.field_status',
      type: 'select',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      options: [
        { value: 'to_read', label: 'status.to_read' },
        { value: 'reading', label: 'status.reading' },
        { value: 'read', label: 'status.read' }
      ]
    },
    {
      name: 'rating',
      label: 'confirm_book.field_rating',
      type: 'number',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'Ex: 4'
    },
    {
      name: 'contents',
      label: 'confirm_book.field_contents',
      type: 'rows',
      columns: [
        { name: 'title', label: 'confirm_book.contents_title' },
        { name: 'author', label: 'confirm_book.contents_author' },
        { name: 'pages', label: 'confirm_book.contents_pages' }
      ],
      showIn: ['edit', 'confirm', 'detail', 'manual'],
      group: 'metadata'
    },
    {
      name: 'comments',
      label: 'confirm_vinyl.field_comments',
      type: 'textarea',
      showIn: ['edit', 'confirm', 'manual'],
      group: 'metadata',
      placeholder: 'confirm_vinyl.comments_placeholder'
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
      book_total: items.reduce((acc, i) => acc + Number(i.quantity || 1), 0),
      book_manga: countByFormat('manga'),
      book_comic: countByFormat('comic'),
      book_hardcover: countByFormat('hardcover'),
      book_paperback: countByFormat('paperback'),
      book_digital: countByFormat('digital'),
      author: getTop('author'),
      publisher: getTop('publisher')
    };
  },

  formatForView(item: any): any {
    if (!item) return null;
    const obj = item.toObject ? item.toObject() : item;
    return {
      ...obj,
      author: obj.author || 'Unknown',
      cover_image: obj.cover_image || '/ressources/no_book.png',
      publisher: obj.publisher || '',
      year: obj.year || '',
      pages: obj.pages || 0,
      language: obj.language || '',
      series: obj.series || '',
      volume: obj.volume || null,
      readingStatus: obj.readingStatus || 'to_read',
      rating: obj.rating || 0,
      location: obj.location || '',
      genre: obj.genre || '',
      quantity: obj.quantity || 1
    };
  },

  async findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null> {
    const matchFormat = data.format || 'paperback';
    const isbn = data.isbn || data.barcode;
    const owned = and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Book'),
      matchFormat ? eq('format', matchFormat) : null
    );

    if (isbn) {
      const cleanIsbn = String(isbn).replace(/[- ]/g, '');
      const item = await db.items.findOne(and(owned, or(eq('isbn', cleanIsbn), eq('barcode', cleanIsbn))), { defaults: true });
      if (item) return item;
    }

    return db.items.findOne(and(
      owned,
      ci('title', (data.title || '').trim()),
      ci('author', (data.author || data.creator || '').trim())
    ), { defaults: true });
  },

  async findPotentialDuplicates(collectionId: any, data: Record<string, any>): Promise<any[]> {
    const matches: Filter[] = [];
    const cleanIsbn = String(data.isbn || data.barcode || '').replace(/[- ]/g, '');
    if (cleanIsbn) {
      matches.push(eq('isbn', cleanIsbn), eq('barcode', cleanIsbn));
    }
    const title = (data.title || '').trim();
    const author = (data.author || data.creator || '').trim();
    if (title && author) {
      matches.push(and(ci('title', title), ci('author', author)));
    }
    if (matches.length === 0) return [];
    return db.items.find(and(
      eq('collection', idOf(collectionId)),
      eq('in_wishlist', false),
      eq('kind', 'Book'),
      or(...matches)
    ));
  },

  async getVariants(item: any): Promise<any[]> {
    if (!item) return [];
    return db.items.find(and(
      eq('collection', idOf(item.collection)),
      eq('in_wishlist', false),
      eq('kind', 'Book'),
      ne('_id', idOf(item._id)),
      ci('title', String(item.title ?? '')),
      ci('author', String(item.author ?? ''))
    ));
  },

  // For books the ISBN and the generic barcode are the same identifier; keep both in
  // sync so a manual entry (where the user only fills the ISBN-labelled barcode field)
  // still populates the dedicated `isbn` field, and vice-versa.
  normalizeForSave(data: Record<string, any>): void {
    const isbn = String(data.isbn || '').replace(/[- ]/g, '');
    const barcode = String(data.barcode || '').replace(/[- ]/g, '');
    const canonical = isbn || barcode;
    if (canonical) {
      if (!data.isbn) data.isbn = canonical;
      if (!data.barcode) data.barcode = canonical;
    }
  },

  getManualDefaults(): Record<string, any> {
    return {
      title: '',
      author: '',
      publisher: '',
      year: '',
      barcode: '',
      format: 'paperback',
      quantity: 1,
      pages: null,
      language: 'fr',
      series: '',
      volume: null,
      readingStatus: 'to_read',
      rating: 0,
      comments: '',
      location: '',
      cover_image: '/ressources/no_book.png',
      user_image: ''
    };
  },

  async refreshItem(item: any, req: any): Promise<Record<string, any>> {
    // A book added from Open Library is refreshed from it, its edition being the print it is.
    if (item.source === 'openlibrary' && /^OL\d+M$/.test(String(item.source_id || ''))) {
      const fresh: any = await new OpenLibraryProvider().getDetails(item.source_id, {});
      return {
        cover_image: fresh.cover_image,
        description: fresh.description,
        genres: fresh.genres,
        genre: fresh.genres[0] || '',
        pages: fresh.pages,
        language: fresh.language,
        publisher: fresh.publisher,
        isbn: item.barcode_locked ? item.isbn : fresh.isbn,
        barcode: item.barcode_locked ? item.barcode : fresh.isbn
      };
    }

    // Hardcover's numeric id first: it survives a title fix, the slug does not, since the
    // slug is derived from the title. The slug remains the way in for a book saved before
    // the id was kept, and for one whose id no longer answers (a record merged into
    // another on Hardcover's side).
    const bookId = item.source === 'hardcover' && /^\d+$/.test(String(item.source_id || ''))
      ? parseInt(String(item.source_id), 10)
      : null;
    if (!bookId && !item.hardcover_slug) {
      throw new PermanentRefreshError('No Hardcover id or slug to refresh');
    }

    const apiKey = process.env.HARDCOVER_API_KEY;
    // The item's own ISBN says which print it is: the one picked on the confirm page or
    // typed in by hand, not necessarily the book's most read edition.
    const isbn = normalizeIsbn(item.isbn || item.barcode);
    const editions = editionsQuery(isbn);
    const bookFields = `
          id
          slug
          title
          description
          cached_contributors
          release_year
          pages
          image { url }
          taggings {
            tag { tag }
          }
          ${editions.selection}`;

    const lookup = async (query: string, variables: Record<string, any>): Promise<any> => {
      const dataRes = await fetchJson('https://api.hardcover.app/v1/graphql', {
        method: 'POST',
        headers: {
          'Authorization': apiKey?.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query, variables: isbn ? { ...variables, isbn } : variables })
      });
      if (dataRes.errors) {
        console.error("[ERR] Hardcover GraphQL:", dataRes.errors);
        throw new Error(dataRes.errors[0]?.message || 'GraphQL Error');
      }
      return dataRes?.data;
    };

    let bookData: any = null;
    if (bookId) {
      const data = await lookup(
        `query bookById($id: Int!${editions.variables}) { books_by_pk(id: $id) { ${bookFields} } }`,
        { id: bookId }
      );
      bookData = data?.books_by_pk || null;
    }
    if (!bookData && item.hardcover_slug) {
      const data = await lookup(
        `query bookBySlug($slug: String!${editions.variables}) { books(where: { slug: { _eq: $slug } }, limit: 1) { ${bookFields} } }`,
        { slug: item.hardcover_slug }
      );
      bookData = data?.books?.[0] || null;
    }
    if (!bookData) {
      throw new Error('Not found on Hardcover API');
    }

    const matchedIsbn = preferPickedEdition(bookData);
    const provider = new HardcoverProvider();
    const formatted = (provider as any).formatHardcoverBook(bookData);
    if (!formatted) {
      throw new Error('Formatting failed');
    }

    const patch: Record<string, any> = {
      cover_image: (matchedIsbn && bookData.editions[0]?.image?.url) || formatted.cover_image,
      description: formatted.description,
      genres: formatted.genres,
      genre: formatted.genres[0] || '',
      // Hardcover's pages are addressed by slug, so the link follows the book when its
      // title is corrected. A book found by its slug alone gets the id from then on,
      // which is what keeps it refreshable through the next rename.
      hardcover_slug: formatted.hardcover_slug || item.hardcover_slug,
      source: 'hardcover',
      source_id: String(bookData.id)
    };
    // Edition details come from the item's own edition, or from the most read one when
    // the item names none. An ISBN Hardcover does not know keeps what the item holds:
    // another print's publisher and page count would be wrong for it.
    if (matchedIsbn || !isbn) {
      Object.assign(patch, {
        pages: formatted.pages,
        language: formatted.language,
        isbn: item.barcode_locked ? item.isbn : formatted.isbn,
        barcode: item.barcode_locked ? item.barcode : formatted.isbn,
        publisher: formatted.publisher
      });
    }
    return patch;
  }
};

export default booksPlugin;
