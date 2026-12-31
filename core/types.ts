import type { Filter, Sort } from './db/filter';
import type { StoredFields } from './db/storedFields';

// What a spine on the shelf is the edge of: a cardboard sleeve, a hinged plastic case,
// a moulded media case, a bound book or a box.
export type SpineShape = 'sleeve' | 'jewel' | 'case' | 'book' | 'box';

/** What happened when an item was saved (ItemListener.onItemSaved). */
export interface ItemSavedContext {
  kind: string;
  collection: string; // id of the collection the item is in
  created: boolean;
  // The fields that changed, those a collection added as `extra.<name>`. Dates of change
  // and other notes the app keeps are never listed, nor told on their own. A wish that was
  // received is a change of `in_wishlist`.
  changed: string[];
  previous: any | null; // the item as it was, null when it was created
}

/**
 * Hearing about items, for a plugin that keeps something else in step with them (another
 * service, a file, a notification). Called after the change is stored, on the side and one
 * at a time: a failure is logged and never reaches the person saving. What a listener
 * writes itself is not told back to it. See core/itemEvents.ts for what is not promised.
 */
export interface ItemListener {
  // The kinds to hear about ('Music'). Left out: a type hears about its own items, an
  // integration about all of them.
  listensTo?: string[];
  onItemSaved?(item: any, context: ItemSavedContext): void | Promise<void>;
  onItemDeleted?(item: any, context: { kind: string; collection: string }): void | Promise<void>;
  // A backup was restored: the items were replaced at once, with no event for each. Null
  // for the whole instance.
  onItemsRestored?(context: { collection: string | null }): void | Promise<void>;
}

/**
 * A plugin with no type of its own: it adds nothing to collect, and attaches to the items
 * of the others. Default export of plugins/<id>/index.ts, like a type.
 */
export interface IntegrationDefinition extends ItemListener {
  integration: true;
  id: string; // the folder name
  name: string;
  // Variables it needs. Until all of them are set it is neither started nor told anything.
  requiredEnvKeys?: string[];
  start?(): void | Promise<void>; // same as PluginDefinition.start
}

/**
 * A spine's picture (PluginDefinition.spineArt). `strip`: the columns x to x + w of a
 * picture textureW by textureH, stretched over the spine. `cover`: the left edge of the
 * item's cover, darkened, under its title.
 */
export interface SpineArt {
  url: string;
  mode: 'strip' | 'cover';
  x?: number;
  w?: number;
  textureW?: number;
  textureH?: number;
  // For a strip: the printed part of the spine, as shares of its height, when the spine
  // is not printed from end to end, and the colour of what is around it.
  paper?: { top: number; height: number; around: string };
}

export interface PluginDefinition extends ItemListener {
  id: string;
  kind: string;
  label: string;
  icon: string;
  routePrefix: string;
  collectionType: string;

  // Suffix for the legacy i18n key families (add_vinyl, edit_book, confirm_game...)
  i18nKey: string;

  // Display order (navbar, tabs, widgets, admin), ascending. Default 100.
  order?: number;

  // Enabled by default on a fresh install (default false, opt-in)
  enabledByDefault?: boolean;

  // Declarative properties that keep the core agnostic

  // Field holding the external API id (discogs_id, tmdb_id, igdb_id, hardcover_slug)
  externalIdField?: string;

  // True when that id names one precise edition (a pressing, a LEGO set, a card printing)
  // rather than the work itself (a film, a game): two items holding different ids are then
  // never the same thing, whatever title and creator they share. Default false.
  externalIdIsEdition?: boolean;

  // The one spelling two forms of the same edition id share, when owners write it several
  // ways ("60004" on a LEGO box, "60004-1" in the database). Only read to compare them.
  normalizeEditionId?(id: string): string;

  // How the edit form words that id. A plugin whose id means something particular to its
  // owner says so here (music explains what a wrong Discogs id does to an estimate);
  // without them the form falls back to the generic wording in common.external_id_*.
  externalIdLabel?: string;
  externalIdHint?: string;

  // "Source" link shown on the detail page (Discogs, TMDB, Hardcover...)
  externalLink?(item: any): { label: string; url: string } | null;

  // Extra fields scanned by the collection's "creator" filter (e.g. label, publisher, studio)
  creatorSearchFields?: string[];

  // Summary field shown in the confirm page's left column (label/publisher/studio)
  summaryField?: { label: string; field: string };

  // This plugin absorbs old items with no `kind` field (pre-plugins compat, music)
  matchesLegacyItems?: boolean;

  // Extra URL keywords for type detection (e.g. vinyl, cd, discogs)
  pathAliases?: string[];

  // Anti rate-limit delay between two items during a bulk refresh (ms, default 500)
  bulkRefreshDelayMs?: number;

  // Shows the price estimate block on the detail page (needs externalIdField + an /api/estimate apiRoute)
  supportsPriceEstimate?: boolean;
  // The plugin's own fixed-list fields shown in the collection's filter bar until the
  // collection says otherwise. The others stay off by default (see core/filterFields.ts).
  defaultFilters?: string[];
  // Fields of interest to few, folded into the "More details" block of the item page
  // until the collection says otherwise (see core/detailPlacement.ts).
  detailFolded?: string[];
  // Where this collection put each field it moved on the item page, set on the decorated
  // plugin from the customization; never declared by a plugin.
  detailPlacement?: Record<string, 'shown' | 'more' | 'hidden'>;
  // Brings the items already stored up to date with what the plugin now keeps, run at
  // boot and after a restore. Must be idempotent and must not reach the network. Returns
  // how many items it changed.
  migrateItems?(): Promise<number>;
  // Background work the plugin keeps going while the server runs (a lookup a few items
  // at a time), started once the server is up. Its timers must not hold the process open.
  start?(): void | Promise<void>;
  // Stylesheets of public/ the pages load for this plugin's drawings (its 3D boxes), as
  // site paths ("/styles/box3d.css").
  stylesheets?: string[];

  // Format badge shown on cards (collection/wishlist/dashboard).
  // If absent, the core derives label+color from `formats` and the item's format.
  cardBadge?(item: any, settings?: any): { label: string; colorClass: string };

  // Fields shown under the cover on cards, in this order (see cardFields.ts).
  // Defaults to the creator field alone. Capped at MAX_CARD_LINES.
  defaultCardFields?: string[];
  // Fields shown as columns in the table view. Without it, the card fields and the location.
  tableColumns?: string[];

  // Per-field presentation on cards; 'text' (default) is a plain line.
  cardFieldStyles?: Record<string, 'text' | 'pill' | 'dot'>;

  // Rewrites a field's card value (e.g. trimming redundant words). Returning null or
  // undefined leaves the generic reading in place; an empty string drops the line.
  cardFieldValue?(name: string, item: any): string | null | undefined;

  // What the plugin's items store on top of the fields every item has (see
  // core/db/storedFields.ts). Declared without reference to any database.
  storedFields: StoredFields;

  formFields: FieldDefinition[];

  formats: FormatOption[];

  // Whether one edition may hold several of these formats at once (a 4K UHD sold with
  // its Blu-ray). The core then adds an "also contains" field, and the format filter,
  // the counts per format and the card badge read it (see core/extraFormats.ts).
  multipleFormats?: boolean;

  // Real-world footprint of one item standing on its spine, per format value, in
  // millimetres. What the shelf view draws to scale: a CD is thicker than an LP sleeve
  // but far shorter, and that is what makes a mixed shelf read as a real one.
  // A plugin that declares nothing, or a format missing from the map, falls back to
  // SPINE_FALLBACK in core/spine.ts.
  //
  // `shape` says what kind of object the spine belongs to, which is how the shelf draws
  // its few telling details (a jewel case hinge, the rounded top of a DVD case, the
  // bands of a bound book). Left out, the spine is drawn plain.
  spineSize?: Record<string, { thickness: number; height: number; shape?: SpineShape }>;

  // The size of one item, when the plugin knows it better than its format says (a game's
  // case is its platform's). Millimetres again, but drawn at true scale in both
  // directions, where a format's thickness is compressed. That can be too thin for a name:
  // meant for a spine whose picture says it (spineArt), or one wide enough. `round`: its
  // edges are, and the spine is shaded so. Null leaves it to spineSize.
  spineSizeFor?(item: any, pluginSettings: Record<string, any>): { thickness: number; height: number; shape?: SpineShape; round?: boolean } | null;

  creatorField: string;

  extraSearchFields?: string[];

  // Extra entries of the collection's sort menu, offered while this type is the one
  // selected. Each sorts on its fields in order, then on the title, all in the direction
  // picked: books order a run of volumes by series, then volume number.
  sortOptions?: PluginSortOption[];

  // The plugin's single historical provider. Superseded by `sources`, and still read
  // when a plugin declares no source of its own: it is then treated as one source
  // bearing the plugin's own id, so third-party plugins keep working untouched.
  searchProvider?: SearchProvider;

  // Where this plugin can look items up, in the order it prefers them. The first one
  // is the plugin's default, and the one the stored reference of every item predating
  // this field is attributed to (see the migration).
  sources?: ExternalSource[];

  // Custom EJS partial rendered in the search form ('top' and 'bottom' zones)
  searchFormPartial?: string;

  // Names of the fields that partial adds to the form. Their posted values reach the
  // source's search in its options, and come back to the partial as `searchFields` so a
  // search keeps what was picked for the next one.
  searchFormFields?: string[];

  // What an item about to be looked up by a CSV import tells the sources beyond its
  // title (the platform of a game, say), as search options. Called with the mapped row.
  enrichSearchOptions?(data: Record<string, any>): Record<string, any>;

  // The plugin's single historical image provider. Superseded by sources declaring
  // searchImages, and still merged in alongside them, so a plugin that declares only
  // this keeps the picker it had.
  imageSearchProvider?: ImageSearchProvider;

  // Value of the `type` param for /admin/api/search-image-universal ('music', 'book', 'movie', 'game')
  imageSearchType?: string;

  supportsBarcodeSearch?: boolean;

  // True for a plugin whose items have no scannable retail barcode of their own (a single
  // trading card, unlike its sealed booster box). Swaps the add page's barcode scanner for
  // a "Scan card" photo flow: a photo of the card is identified by the AI assist
  // (core/ai/cardScan.ts) into a search query, handed to this plugin's own source exactly
  // like a typed search - see POST /add-{id}/card-scan in itemRoutes.ts. Implies no barcode
  // scan (see hasBarcodeScan in core/sources.ts) and hides the generic AI photo search,
  // which this replaces for card plugins. Without the AI assist, the card is searched by
  // name only.
  supportsCardScan?: boolean;

  // Noise terms stripped from the title returned by the barcode lookup (e.g. 'DVD', 'Blu-ray', 'PS5'),
  // to sharpen the external search query. Plugin-specific (keeps the core agnostic).
  barcodeNoiseTerms?: string[];

  // Hides the "Scan Barcode" affordance on the add page entirely. Unlike supportsBarcodeSearch
  // (which only controls whether a scan gets resolved through a UPC lookup service before
  // searching), this is for a provider whose search can't do anything useful with a barcode
  // at all - e.g. BoardGameGeek, which indexes titles only.
  noBarcodeScan?: boolean;

  // CSS aspect-ratio class for the plugin's own pages (detail, add/edit forms),
  // e.g. 'aspect-square' for music. Default 'aspect-[2/3]'. The item grids follow
  // the collection-wide setting instead, see views/partials/albums-grid.ejs.
  aspectRatioClass?: string;

  // Image shown for items with no cover of their own. Resolved at render time (see
  // registry.ts), so changing it updates every coverless item at once.
  // Defaults to DEFAULT_PLACEHOLDER_IMAGE when absent.
  placeholderImage?: string;

  // Legacy capability flag retained for custom-plugin config compatibility. The core
  // image gallery is now available to every plugin regardless of this value.
  supportsUserImage?: boolean;

  // Superseded by a source declaring searchImages, and still honoured: an extra endpoint
  // whose results are merged into the image picker. It was the one way to have two image
  // services behind one plugin (music: iTunes covers plus the Discogs gallery of the
  // physical object) before sources could say so themselves.
  secondaryImageSearchPath?: string;

  // Legacy icon setting retained for custom-plugin config compatibility.
  secondaryImageIcon?: string;

  // Optional i18n key naming the gallery's main image on the item page. `secondary`
  // remains accepted so existing third-party plugin definitions keep typechecking.
  imageLabels?: { main: string; secondary?: string };

  getStats(items: any[]): PluginStats;

  formatForView(item: any): any;

  // Duplicate detection is scoped to a single collection (each collection is an
  // independent container: the same item may exist in two collections separately).
  findDuplicate(collectionId: any, data: Record<string, any>): Promise<any | null>;

  // Broader duplicate candidates for the confirm page's warning banner
  // (e.g. same discogs_id OR same title+artist, without filtering by format)
  findPotentialDuplicates?(collectionId: any, data: Record<string, any>): Promise<any[]>;

  // Form fields the duplicate warning depends on (e.g. ['media_type','variant_color'])
  duplicateCheckFields?: string[];

  // Extra fields copied onto the existing record when merging a duplicate,
  // on top of externalIdField and barcode (e.g. books -> ['isbn']).
  backfillFields?: string[];

  // Fields dropped when copying an item into a new entry, on top of its own id and
  // barcode. For ids that name one edition rather than the work (music's Discogs release
  // and the source pair pointing at it, a book's ISBN). Optional.
  copyDropFields?: string[];

  // The parts the condition of a copy is told by, by default (core/copyCondition.ts): a
  // record's disc and sleeve, a game's box and manual. A collection may change them. The
  // scale they are rated on, and the field telling which parts apply (a console has no
  // manual), when they depend on the kind of item.
  conditionParts?: import('./copyCondition').ConditionPart[];
  conditionScale?: import('./copyCondition').ConditionScale;
  conditionKindField?: string;
  // The drawing of a part (core/pixelIcons.ts) when it depends on the item: a cartridge or
  // a disc, after the console. Undefined falls back to the part's own `icon`.
  conditionIcon?(partId: string, item: any): string | undefined;

  // Shortcuts offered for the navbar (personalisation); ids are stored in settings.navbarShortcuts
  navbarShortcuts?: NavbarShortcut[];

  // Stats widgets offered for the dashboard; ids are stored in settings.statsWidgets
  // and must match the keys returned by getStats()
  statsWidgets?: StatWidget[];

  // Bulk imports specific to the plugin, mounted on POST /import/{id}
  importers?: PluginImporter[];

  // Arbitrary API routes for the plugin (e.g. /api/estimate for music), mounted as-is
  apiRoutes?: PluginApiRoute[];

  // Options offered for the dashboard's "quick add" button
  fastAddOptions?: FastAddOption[];

  // Collection-level actions (buttons in the /collection header), declared by the plugin.
  // The core renders them generically and provides the standardized behaviors (estimate, importer-sync).
  collectionActions?: CollectionAction[];

  // Required environment variables (API keys). The module stays disableable
  // until all of them are present; the admin shows an indicator.
  requiredEnvKeys?: string[];

  // Ready-made request types offered to the collection's admin next to the core's own
  // (a loan, a gift) while the plugin is on. Only a starting point for the builder:
  // nothing is created until the admin saves it, and from then on it is the collection's
  // own type. Words are i18n keys, or plain text for a plugin that has none.
  requestTemplates?: RequestTemplate[];

  // Extra plugin-specific settings (⚙ button in the admin).
  // Values stored in settings.pluginSettings[plugin.id][key] and read by the plugin.
  settings?: PluginSetting[];

  getVariants(item: any): Promise<any[]>;

  getManualDefaults?(): Record<string, any>;

  // Optional in-place normalization of the assembled save payload before persistence
  // (e.g. books keep `isbn` and `barcode` in sync). Runs for both create and edit.
  normalizeForSave?(data: Record<string, any>): void;

  // An id typed by hand into the external id field that the field cannot hold as it is,
  // such as an IMDB id on a field of TMDB ids: the patch that points the item at the
  // matching record (the plugin's own id, plus whatever has to change with it), or null
  // when nothing matches. Throws when the lookup could not be made at all (a source down,
  // a key missing). Asked before a create or an edit is saved; may reach the network.
  resolveExternalId?(value: string, context: { language: string }): Promise<Record<string, any> | null>;

  // How to word, in one short line, what an item holds: a show says which seasons are
  // owned. Returns a translation key and its parameters, since a plugin cannot translate,
  // or null when the contents need no mention. Shown on the collection card and on the
  // item page, so someone reads it off the shelf without opening anything.
  cardContains?(item: any, contains: any[]): { key: string; params: Record<string, any> } | null;

  // Takes over the creation of a new item when one submission is not one document: adding a
  // TV show creates the show and each of its seasons, which are items in their own right.
  // Return false to let the standard single-item creation run, which is what every plugin
  // that does not implement this does.
  //
  // Ownership of the whole step, not a post-processing hook: the plugin decides what
  // already exists, what to attach to what, and what merging means for its own shapes,
  // none of which the core can express without learning the plugin's vocabulary. Only
  // reached on a create, never on an edit.
  handleCreate?(data: Record<string, any>, ctx: {
    body: Record<string, any>;
    ownerId: any;
    collectionId: any;
    // What this member may see: an item hidden from them is not one to attach to.
    visible: Filter;
    language?: string;
  }): Promise<boolean>;

  // Text fields whose input suggests values instead of constraining them. The collection's
  // existing values are always offered; `suggestionsFor` adds what the plugin knows about
  // the item at hand. See core/fieldSuggestions.ts.
  suggestionFields?: string[];
  suggestionsFor?(field: string, item: any): string[];

  partialsPath?: string;

  // Draws some of the plugin's items its own way instead of their flat cover (the games'
  // 3D boxes). customCover says, per item, what to draw (anything truthy, handed to the
  // partials as `cover`) or null for the usual cover. The partials live in partialsPath:
  // gridCoverPartial fills a grid tile, detailCoverPartial the cover of the detail page.
  customCover?(item: any, pluginSettings: Record<string, any>): any;
  gridCoverPartial?: string;
  detailCoverPartial?: string;
  // A picture for the item's spine on the furniture view, instead of its tint and title:
  // a strip cut out of a larger picture, or the cover's own edge.
  spineArt?(item: any, pluginSettings: Record<string, any>): SpineArt | null;

  detailZones?: DetailZone[];

  // Fetches fresh metadata for an item and says what to write. Owns the whole step,
  // request included, which is what a plugin needs when its refresh asks its API
  // something its search never asks (music reads the release's barcode identifiers,
  // books run a query of their own). Only ever reaches the plugin's historical
  // provider, so an item filled in from another source cannot be refreshed this way:
  // prefer mergeRefresh where the refresh is a plain lookup by id.
  refreshItem?(item: any, req: any): Promise<Record<string, any>>;

  // How fresh details from a source fold into an item that already exists. The fetch
  // belongs to the source, the merge belongs here: only the plugin knows that a provider
  // returning no publisher means "keep the one we have" rather than "clear it", or that
  // the owner's own notes on an episode outlive the episode being re-read.
  //
  // Pure, and the core writes what it returns. Declaring it is what makes an item
  // refreshable from whichever source filled it in rather than from one provider.
  mergeRefresh?(item: any, details: ConfirmData): Record<string, any>;

  bulkRefresh?: BulkRefreshProvider;
}

export interface FieldDefinition {
  name: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'radio-cards' | 'boolean' | 'rating' | 'hidden' | 'tags' | 'textarea' | 'date' | 'rows' | 'condition' | 'custom';
  required?: boolean;
  options?: { value: string; label: string; icon?: string }[];
  // A `rows` field's columns (core/rowsField.ts). A custom field gives them as options.
  columns?: { name: string; label: string }[];
  // A `condition` field's parts, scale and kind field as the collection has them, set by
  // the per-collection decoration (core/pluginCustomization.ts, core/copyCondition.ts).
  conditionParts?: import('./copyCondition').ConditionPart[];
  conditionScale?: import('./copyCondition').ConditionScale;
  conditionKindField?: string;
  // Set on the field one part of a condition stands for (core/bulkEdit.ts): the part, and
  // its name for the label.
  conditionPart?: string;
  labelPart?: string;
  default?: any;
  showIn: ('edit' | 'add' | 'confirm' | 'detail' | 'manual')[];
  group?: 'main' | 'metadata' | 'status' | 'hidden';
  partial?: string;
  placeholder?: string;
  hint?: string;
  showCondition?: 'manual-only' | 'api-only' | 'always';
  // Shown only while another field of the item holds one of `values` ('' standing for
  // no value yet): a console has a manufacturer, a game a developer. On a form the field
  // follows the other one as it changes, and while hidden it is not posted, so what it
  // stored stays (core/fieldConditions.ts).
  showWhen?: { field: string; values: string[] };

  // User-defined field declared in settings.pluginExtraFields, not by the plugin itself.
  // Its value is stored under item.extra[name] instead of a real schema path.
  extraField?: boolean;
}
export interface SearchProvider {
  name: string;
  search(query: string, options: SearchOptions): Promise<SearchResult[]>;
  getDetails(id: string, options: any): Promise<ConfirmData>;
}

export interface SearchOptions {
  limit?: number;
  [key: string]: any;
}

export interface SearchResult {
  id: string;
  title: string;
  creator: string;
  year?: string;
  cover_image?: string;
  images?: string[];
  [key: string]: any;
}

export interface ConfirmData {
  title: string;
  creator: string;
  cover_image?: string;
  images?: string[];
  [key: string]: any;
}

export interface ImageSearchProvider {
  search(query: string, options?: { language?: string }): Promise<string[]>;
}

/**
 * One external service a plugin can look items up in.
 *
 * A plugin says what an item *is*; a source says where its metadata can be found. The
 * two are separate because the same medium has several databases behind it, and which
 * one answers best depends on what is being collected: IGDB knows recent games, an
 * archive of the era knows MS-DOS.
 *
 * The `id` is written onto every item the source fills in, so it must stay stable for
 * the life of the source: changing it orphans everything already saved. It is also
 * global rather than per-plugin, since a source is free to serve several plugins.
 */
export interface ExternalSource {
  id: string;

  // Shown to the user: on a result badge, in an error message. Plain text, not a key.
  name: string;

  // Environment variables this source needs. It stays out of every list until all of
  // them are set, which is what lets a plugin ship a source nobody has configured.
  requiredEnvKeys?: string[];

  // Page of the item on the source's own site, from the id it handed out. What the
  // detail page links to for an item the plugin's own externalLink cannot place,
  // because that one only knows the plugin's historical provider.
  itemUrl?(externalId: string): string | null;

  // The item path that holds this source's record id on items saved before sources
  // existed, which is how the boot migration gives them their `source`/`source_id` pair.
  // Defaults to the plugin's externalIdField. `null` when no stored path holds an id this
  // source's getDetails accepts: such items keep no pair and refresh through the plugin's
  // own hook, rather than carrying an id the source cannot look up.
  legacyIdField?: string | null;

  // How long a CSV import waits on one lookup of this source before counting the row as
  // not found. Unset, the import's own default. A source that is slow by nature sets
  // more than its own request timeout, so its lookups end on their own rather than
  // being abandoned while they still hold the source's request slot.
  lookupTimeoutMs?: number;

  // i18n key of a caution shown on the import screens when this source is the one that
  // fills in the file, for a source whose lookups are slow or need something from the
  // rows to work well.
  importNote?: string;

  // What this source can answer. A source implements the capabilities it has and no
  // more, and the core asks before it calls: a database of cover art has no item to
  // hand over and nothing to attribute, and forcing it to pretend otherwise would put
  // unopenable results in front of the user.

  // Metadata search. Comes as a pair with getDetails: a result nobody can expand is a
  // dead end, so a source offering one without the other is not offered for searching.
  search?(query: string, options: SearchOptions): Promise<SearchResult[]>;
  getDetails?(id: string, options: any): Promise<ConfirmData>;

  // Image search: bare URLs, for the picker in the image manager. Every image-capable
  // source of a plugin is asked at once and the results are merged, since images are
  // gathered rather than chosen from one place: a vinyl's front cover lives on one
  // service and the scan of its inner sleeve on another.
  searchImages?(query: string, options?: { language?: string }): Promise<string[]>;

  // True when this source's search reads the query as one exact item rather than a
  // description (an ISBN for Hardcover), so a single hit is the item and not a guess.
  // What lets scan mode (settings.instantAdd) save it without the confirm page being
  // looked at. Left unset by any source whose search is fuzzy.
  exactQuery?(query: string): boolean;

  // Optional recovery action offered on the add page when this source does not know an
  // exact identifier (an ISBN, say), even if another of the plugin's sources does. Needs
  // exactQuery, which says what counts as an identifier. One per source: the add page
  // shows its button and posts to the generic add-{type}/not-found-action endpoint.
  // Availability is checked when rendering and again when the action is called.
  notFoundAction?: NotFoundAction;
}

export interface NotFoundActionContext {
  identifier: string; // without spaces or hyphens, and accepted by the source's exactQuery
  settings: any;
  req: any;
  t: (key: string, options?: any) => string;
}

export interface NotFoundActionResult {
  // Overrides for the search the add page re-runs after the action succeeds; by default
  // it re-runs the missed identifier against the missed source.
  requery?: { query?: string; source?: string };
}

export interface NotFoundAction {
  id: string;
  label: string; // i18n key or plain text
  description?: string; // i18n key or plain text
  // Whether to offer the action for this missed identifier/context. Also checked by
  // the endpoint, so a direct call cannot run an action that is switched off.
  available?(ctx: NotFoundActionContext): Promise<boolean>;
  handler(
    ctx: NotFoundActionContext,
    params: Record<string, any>
  ): Promise<NotFoundActionResult | void> | NotFoundActionResult | void;
}

export interface PluginSortOption {
  key: string;   // sent as `${key}_asc` / `${key}_desc` in the sort parameter
  label: string; // i18n key
  fields: string[];
}

export interface PluginApiRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string; // full path (e.g. '/api/estimate/:discogsId')
  requireAdmin?: boolean;
  requireEditor?: boolean;
  // Opens the route to a collection's public share links, on top of its members. Only for
  // a read-only page that belongs to an item someone can already see: the episode list of
  // a season is part of what the item is, and a link that shows the item without it leads
  // its visitor to a login screen. The core still decides which item is in reach, so the
  // path must carry it as `:id`; a route that names its item some other way is refused to
  // share visitors rather than served unchecked.
  allowShareView?: boolean;
  handler(req: any, res: any): Promise<any> | any;
}

export interface FastAddOption {
  value: string; // value stored in settings.fastAdd (e.g. 'vinyl')
  label: string; // i18n key
  icon: string; // FontAwesome icon
  color: string; // Tailwind class for the selected background (peer-checked:bg-...)
  url: string; // quick-add button target
}

export interface PluginStats {
  [key: string]: any;
}

export interface BulkRefreshProvider {
  refreshAll(ownerId: any): Promise<void>;
}

export interface FormatOption {
  value: string;
  label: string;
  color?: string; // Tailwind badge class (e.g. 'bg-green-600/90'), default gray if absent
}

export interface NavbarShortcut {
  id: string; // id stored in settings.navbarShortcuts (e.g. 'game_physical')
  label: string; // i18n key
  url: string; // relative URL (e.g. '/collection?type=games&format=physical')
  // FontAwesome icon for the sidebar and the dock (e.g. 'fa-gamepad'). Defaults to the
  // fast-add icon of the format the URL filters on, then to the plugin's icon.
  icon?: string;
}

export interface StatWidget {
  id: string; // id stored in settings.statsWidgets, matches a getStats() key
  label: string; // i18n key
  icon: string; // FontAwesome icon (e.g. 'fa-gamepad')
  color: string; // Tailwind classes for the badge background
  text?: string; // Tailwind class for the text (count widgets)
  kind: 'count' | 'top'; // 'count' -> number; 'top' -> { name, count }
  // What a click on the widget opens on the collection page: the plugin's items, then
  // narrowed to a format, to fixed values of its filters (`where`, field name to
  // value), and for a 'top' widget to the value it names (`field`, the item field it
  // counts). Each one goes through a filter the collection shows; when one is switched
  // off the widget is not a link, rather than open a page wider than what it counts.
  // Left out, the widget is not a link either.
  link?: { format?: string; where?: Record<string, string>; field?: string };
}

export interface RequestTemplate {
  // Unique within the plugin; offered as `<plugin id>.<id>`.
  id: string;
  name: string;
  // One of REQUEST_TYPE_ICONS (core/requestTypes.ts); anything else shows the first.
  icon: string;
  description?: string;
  minRole?: 'viewer' | 'editor' | 'admin';
  visibility?: 'members' | 'private';
  holder?: 'none' | 'sender' | 'recipient';
  fields?: { label: string; type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'boolean'; required?: boolean; options?: string[]; deadline?: boolean }[];
  steps?: { label: string; out?: boolean }[];
}

export interface PluginSetting {
  key: string; // key stored in settings.pluginSettings[pluginId][key]
  label: string; // i18n key or plain text
  type: 'boolean'; // extensible later (select, text...)
  default?: any;
  description?: string; // i18n key or plain text (help shown under the toggle)
}

export interface PluginImporter {
  id: string; // URL segment: POST /import/{id}
  requireAdmin?: boolean;
  handler(req: any, res: any): Promise<any> | any;

  // Declarative UI rendered generically in the admin (button + modal + progress).
  // Absent = the import stays reachable via the API but has no admin button.
  ui?: ImporterUI;
}

export interface ImporterUI {
  label: string; // i18n key, button/card title
  icon: string; // FontAwesome icon (e.g. 'fa-rss')
  description?: string; // i18n key, subtitle
  color?: string; // Tailwind accent class (e.g. 'amber')
  help?: string[]; // i18n keys, help steps (optional, e.g. Goodreads guide)
  warning?: string; // i18n key, warning shown before the button
  fields: ImportField[];
  submitLabel: string; // i18n key, submit button label
}

export interface ImportField {
  name: string; // name sent in the POST body
  label: string; // i18n key
  type: 'text' | 'url' | 'textarea' | 'select' | 'file';
  placeholder?: string;
  hint?: string; // i18n key
  required?: boolean;
  default?: string;
  accept?: string; // for type 'file' (e.g. '.csv')
  fileEncoding?: 'text'; // 'file' is read and sent as text in this field
  options?: { value: string; label: string }[]; // for type 'select'
}

export interface DetailZone {
  id: string;
  partial: string;
}

// Collection-level action button (in the /collection header), declared by a plugin.
// Two standardized behaviors rendered generically by the core:
//  - 'estimate': opens the estimate modal and sums the price of the whole collection
//    by calling the declared endpoints (reusable for a global "total value":
//    iterate registry.getAll().flatMap(p => p.collectionActions)).
//  - 'importer-sync': triggers POST /import/{importerId} (via socket.io), then reloads the page.
export interface CollectionAction {
  id: string; // unique id within the plugin
  label: string; // i18n key (button text)
  icon: string; // FontAwesome icon (e.g. 'fa-calculator')
  tooltip?: string; // i18n key (title)
  behavior: 'estimate' | 'importer-sync';

  // Only show the button if user.pluginData[plugin.id][requiresUserData] is set
  // (e.g. 'discogsUsername' for the Discogs sync).
  requiresUserData?: string;

  // behavior 'estimate': standardized price estimation capability.
  estimate?: {
    idsEndpoint: string; // GET -> { success, albums: [{ [idField], quantity }] }
    estimateEndpoint: string; // GET `${estimateEndpoint}/${id}` -> { success, price: { value } }
    idField: string; // field holding the external id (e.g. 'discogs_id')
    maxMultiplier?: number; // upper bound of the price range (default 1.3)
    // Who gives the prices and the currencies it gives them in. A reader on another one is
    // told so before the run, which could only end on an empty total. Left out: any currency.
    // `onItemPage` when the item page shows a price anyway, in a currency the source has.
    quotes?: { by: string; in: readonly string[]; onItemPage?: boolean };
    // Where a finished run is kept and read back for the value chart. Optional: the
    // history is one series per collection, so only the plugin owning it declares it,
    // and a run of another type's estimate shows its total without touching it.
    snapshotEndpoint?: string; // POST { value, minValue, maxValue, itemCount }
    historyEndpoint?: string; // GET -> { success, snapshots, otherCurrencies }
  };

  // behavior 'importer-sync': id of the importer to trigger (POST /import/{importerId}).
  importerId?: string;
}

// How the collection and the wishlist draw the items they hold. The pages themselves
// stay agnostic: they render whichever view is active, and the view selector is built
// from what the registry holds (see core/viewRegistry.ts).
export interface CollectionView {
  id: string;

  // i18n key of the name shown in the view selector
  label: string;

  // FontAwesome icon of the selector button (e.g. 'fa-table-cells')
  icon: string;

  // Display order in the selector, ascending. Default 100.
  order?: number;

  // Partial rendered in place of the item grid, resolved from the page's own
  // directory (e.g. 'partials/albums-grid').
  partial: string;

  // 'items' keeps the per-page selector and the page numbers under the view.
  // 'none' means the view pages over something of its own and hides both.
  paginates: 'items' | 'none';

  // The partial can be rendered on its own and swapped into the page without its
  // scripts running again, which is what lets the search follow the typing. A view
  // whose partial sets itself up with inline scripts leaves it off, and its search
  // applies on Enter through a full page load.
  liveRedraw?: boolean;

  // Merged into the page's view model, and only when this view is the active one:
  // a view nobody is looking at must not cost a query. `base` is what the page has
  // built so far, so a view can read the filters that were already resolved.
  buildData?(context: CollectionViewContext, base: Record<string, any>): Promise<Record<string, any>>;

  // A view can be unavailable rather than empty: it is then neither offered in the
  // selector nor reachable through ?view=, and the page falls back to the default.
  // Async because what makes a view worth offering can live in the database (the
  // shelf has nothing to show a collection with no furniture in it).
  isAvailable?(context: CollectionViewContext): boolean | Promise<boolean>;
}

export interface CollectionViewContext {
  req: any;
  res: any;

  // The collection and the wishlist are the same page over two halves of one shelf,
  // so a view says here whether it makes sense on a list of things nobody owns yet.
  inWishlist: boolean;

  // The resolved filter behind the page: every criterion the filter controls
  // produced, plus the visibility, module and share-scope narrowing, and minus paging
  // and ordering. A view that draws something other than one page of items builds its
  // own query on top of this, so it shows exactly what the filters say it should.
  itemQuery: Filter;

  // The ordering the page resolved, for a view keeping a list of items of its own.
  itemSort: Sort;

  // The same narrowing as itemQuery minus everything the user asked for (search, type,
  // filters): what the collection holds on this page whatever is being looked for. A view
  // that keeps its own shape under a filter draws this and marks what itemQuery matches.
  unfilteredQuery: Filter;

  // Whether itemQuery narrows anything beyond unfilteredQuery.
  isNarrowed: boolean;
}
