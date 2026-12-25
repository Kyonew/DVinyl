import express from 'express';
import QRCode from 'qrcode';
import { registry } from '../registry';
import { viewRegistry } from '../viewRegistry';
import { shelfChoices } from '../shelfStore';
import { CollectionViewContext } from '../types';
import { BASE_URL } from '../../config/constants';
import { requireAuth, requireAuthOrShareView, requireCollectionRole } from '../../middleware/authMiddleware';
import { pluginKindFilter, shareScopeFilter, shelfFilter, visibilityFilter, wishlistHiddenFromViewer } from '../../utils/visibilityHelper';
import { getPublicProtocol, generateBarcodeDataUrl, safeReturnPath } from '../helpers';
import { db } from '../db';
import {
  all, and, asc, ci, contains, desc, eq, Filter, isIn, not, notIn, or, Sort, SortDirection
} from '../db/filter';
import { idOf, isId } from '../db/ids';
import { generateUniqueSlug, setActiveCollection } from '../../utils/collectionHelpers';
import { resolveShelfItems, deleteItemsAndContents } from '../../utils/itemHelpers';
import { checkCollectionCreation } from '../../utils/instanceSettings';
import {
  getExtraFields, buildExtraFieldConditions, parseExtraSort, extraSortKey,
  filterParam, filterPath, isFilterable, isRangeFilter, isPickerFilter, EXTRA_ANY, EXTRA_NONE
} from '../pluginExtraFields';
import { itemSearchFilter } from '../itemSearch';
import { filterCandidates, filterOverrides, activeFilters, CORE_FILTER_IDS, oneSpellingEach } from '../filterFields';
import { isTranslationKey } from '../cardFields';
import { canonicalQuery, MAX_SAVED_FILTERS, newSavedFilter, savedFiltersOf, VIEW_SHORTCUT_PREFIX } from '../savedFilters';
import { conditionPartsFor } from '../copyCondition';
import { duplicateItemIds } from '../duplicateWorks';
import { anyTypeMovesItems, outByItem, outItemIds, requestsEnabled } from '../requests';

const router = express.Router();

// Open to a share link that was asked to open the wishlist too; any other one is sent
// back to the collection it does show.
router.get('/wishlist', requireAuthOrShareView, async (req: any, res: any) => {
  if (wishlistHiddenFromViewer(res)) return res.redirect('/collection');
  const data = await buildShelfView(req, res, true);
  if (!data) return;
  if (isPartialRequest(req)) return renderShelfPartial(res, data, true);
  res.vary('X-Requested-With');
  res.render('wishlist', data);
});

router.get('/collection', requireAuthOrShareView, async (req: any, res: any) => {
  const data = await buildShelfView(req, res, false);
  if (!data) return;
  // The collection's saved views, for its members only: a share link is shown one view
  // of the collection, not the ones its members keep.
  if (!res.locals.isShareView) {
    data.savedFilters = savedFiltersOf(res.locals.settings);
    data.currentFilterQuery = canonicalQuery(req.query);
  }
  if (isPartialRequest(req)) return renderShelfPartial(res, data, false);
  res.vary('X-Requested-With');
  res.render('collection', data);
});

// Live search (see albums-filters.ejs's liveSearchReload) asks for just the results
// fragment instead of the whole page, through this header. A normal navigation never
// sets it, so a bookmarked or shared link always gets real HTML.
function isPartialRequest(req: any): boolean {
  return req.get('X-Requested-With') === 'fetch';
}

// Renders only what a live filter change needs to replace (the active view with its
// pager, and the active-filter pills) as JSON, instead of the full document.
// The JSON answers the very URL the page then moves to, so it is kept out of the
// browser cache: a back navigation to that URL would otherwise show the raw JSON.
function renderShelfPartial(res: any, data: Record<string, any>, isWishlist: boolean) {
  res.set('Cache-Control', 'no-store');
  res.vary('X-Requested-With');
  res.render('partials/shelf-results', { ...data, isWishlist }, (err: any, html: string) => {
    if (err) {
      console.error('Shelf partial render error:', err.message);
      return res.status(500).json({ success: false });
    }
    res.render('partials/active-filter-pills', data, (pillsErr: any, pillsHtml: string) => {
      if (pillsErr) {
        console.error('Filter pills render error:', pillsErr.message);
        return res.status(500).json({ success: false });
      }
      res.json({ success: true, html, pillsHtml, totalItems: data.totalItems, uniqueTitles: data.uniqueTitles });
    });
  });
}

// The collection and the wishlist are the same page over two halves of the same
// shelf, so they share everything below and differ only on `inWishlist`.
// Returns null once it has answered on its own (no collection to show, or a
// failure): the caller must not render on top of a response already sent.
//
// With `orderOnly`, nothing is answered or remembered: it gives the items the page lists
// and their order, all pages together (see listingNeighbors), or null.
async function buildShelfView(req: any, res: any, inWishlist: boolean): Promise<Record<string, any> | null>;
async function buildShelfView(req: any, res: any, inWishlist: boolean, orderOnly: true): Promise<{ itemQuery: Filter; itemSort: Sort } | null>;
async function buildShelfView(req: any, res: any, inWishlist: boolean, orderOnly = false): Promise<any> {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) {
      if (orderOnly) return null;
      res.render('no-collection', { user: res.locals.user, msgKey: req.query.msg });
      return null;
    }
    const settings = res.locals.settings;
    const { search, type, format, location } = req.query;

    const trimmedSearch = typeof search === 'string' ? search.trim() : '';

    let sort = req.query.sort;
    if (sort) {
      if (!orderOnly) res.cookie('sortPref', sort, { maxAge: 365 * 24 * 60 * 60 * 1000 });
    } else {
      sort = (req.cookies.sortPref as string) || 'added_desc';
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    // Remembered per browser like the sort above, rather than stored on the collection:
    // how many items fit on a screen is a property of who is looking, not of what is
    // shared between members. Clamped before it is stored, so a crafted value cannot
    // come back from the cookie on every later request.
    const clampLimit = (value: any) => Math.min(200, Math.max(1, parseInt(value) || 25));
    let limit;
    if (req.query.limit) {
      limit = clampLimit(req.query.limit);
      if (!orderOnly) res.cookie('limitPref', String(limit), { maxAge: 365 * 24 * 60 * 60 * 1000 });
    } else {
      limit = clampLimit(req.cookies.limitPref);
    }

    // Two separate buckets. `conditions` holds the user's criteria, which filterMode
    // 'hide' inverts. `typeFilter` holds what defines *which items the page is about at
    // all* (the selected type): inverting that would widen the page to other types
    // instead of narrowing it, so it always applies as-is.
    const conditions: Filter[] = [];
    let typeFilter: Filter = all();

    // A scoped share link only ever browses the types it allowlists - narrow the
    // plugin list up front so search fields, the type/format filters and the
    // artist/genre/style lookups below all follow suit automatically.
    const shareScope = res.locals.isShareView ? (res.locals.shareScope || []) : [];
    const shareScopedPluginIds = shareScope.length > 0
      ? new Set(shareScope.map((s: any) => s.pluginId))
      : null;
    const enabledPlugins = shareScopedPluginIds
      ? registry.getEnabled(settings).filter(p => shareScopedPluginIds.has(p.id))
      : registry.getEnabled(settings);

    // The filters the selected type shows (see core/filterFields.ts). A filter the
    // collection switched off is read as absent, even from a link that still carries
    // it: no control would be there to show it is narrowing the page, or to clear it.
    // Without a selected type every filter stays, since they span all types at once.
    const selectedPlugin = (type && type !== 'all')
      ? enabledPlugins.find(p => p.id === type)
      : undefined;
    const extraDefs = selectedPlugin ? getExtraFields(settings, selectedPlugin.id) : [];
    const shownFilters = selectedPlugin
      ? activeFilters(filterCandidates(selectedPlugin, extraDefs, conditionPartsFor(settings, selectedPlugin)), filterOverrides(settings?.pluginCustomization, selectedPlugin.id))
      : null;
    const filterShown = (id: string) => !shownFilters || shownFilters.some(c => c.id === id);
    const shownParam = (id: string, value: any) => (filterShown(id) ? value : undefined);
    const genre = shownParam(CORE_FILTER_IDS.genre, req.query.genre);
    const style = shownParam(CORE_FILTER_IDS.style, req.query.style);
    const platform = shownParam(CORE_FILTER_IDS.platform, req.query.platform);
    const decade = shownParam(CORE_FILTER_IDS.decade, req.query.decade);
    const artist = shownParam(CORE_FILTER_IDS.creator, req.query.artist);
    const trimmedArtist = typeof artist === 'string' ? artist.trim() : '';
    // Fields with a filter control: the plugin's own fields the collection switched on,
    // and its user-defined ones it did not switch off.
    const fieldFilters = shownFilters
      ? shownFilters.filter(c => c.field).map(c => c.field!)
      : [];

    // SEARCH QUERY
    if (trimmedSearch) {
      // The notes of a wish are kept from a share link (core/cardFields.ts forShareView).
      conditions.push(itemSearchFilter(settings, enabledPlugins, trimmedSearch, { withoutNotes: inWishlist && res.locals.isShareView }));
    }

    // TYPE / PLUGIN MODULE FILTER
    if (selectedPlugin) {
      // Takes the items predating kinds along for the plugin that claims them
      typeFilter = pluginKindFilter(selectedPlugin);
    }

    // FORMAT FILTER
    if (format && format !== 'all') {
      // An edition holding the format besides its own counts too (core/extraFormats.ts).
      conditions.push(or(ci('media_type', String(format)), ci('format', String(format)), ci('extra_formats', String(format))));
    }

    // LOCATION FILTER
    // Never for a share link: where things are kept is not part of what is being shown
    // (see SHARE_HIDDEN_FIELDS), and a filter left open would let a visitor confirm a
    // shelf name by trying it, which is the same disclosure the hidden control avoids.
    if (location && !res.locals.isShareView) {
      conditions.push(contains('location', String(location)));
    }

    // AWAY FILTER
    // Items a request has taken away (a loan, for one), with whoever has them. Only when
    // one of the collection's request types can do that; never for a share link, which
    // says nothing about who has what.
    const awayFilterOffered = !inWishlist && !res.locals.isShareView && requestsEnabled(res.locals.settings)
      && await anyTypeMovesItems(activeCollectionId);
    const awayFilter = awayFilterOffered && (req.query.away === 'out' || req.query.away === 'in') ? req.query.away : '';
    if (awayFilter) {
      const away = await outItemIds(activeCollectionId);
      conditions.push(awayFilter === 'out' ? isIn('_id', away) : notIn('_id', away));
    }

    // The page as it stands before any of the user's criteria, built through the same
    // narrowing as the query itself so it can never show what the query would hide.
    const unfilteredQuery = shelfFilter({
      collectionId: activeCollectionId,
      inWishlist,
      isAdmin: res.locals.isCollectionAdmin,
      settings,
      shareScope: res.locals.isShareView ? shareScope : null,
      keepInside: !!trimmedSearch
    });

    // DUPLICATES FILTER
    // The items owned more than once as the same work (core/duplicateWorks.ts), found
    // over the whole shelf of the selected type: a vinyl whose CD is also there counts
    // even when the page is narrowed to vinyls. The wishlist has no copies to compare.
    const duplicatesOffered = !inWishlist;
    const duplicatesFilter = duplicatesOffered && req.query.duplicates === 'only' ? 'only' : '';
    if (duplicatesFilter) {
      const ids = await duplicateItemIds(and(unfilteredQuery, typeFilter), selectedPlugin ? [selectedPlugin] : enabledPlugins);
      conditions.push(isIn('_id', ids));
    }

    // ARTIST / CREATOR FILTER
    if (trimmedArtist) {
      const fields = new Set<string>();

      for (const plugin of enabledPlugins) {
        fields.add(plugin.creatorField);
        for (const f of plugin.creatorSearchFields || []) fields.add(f);
      }

      conditions.push(or(...Array.from(fields).map(f => contains(f, trimmedArtist))));
    }

    // GENRE FILTER
    if (genre) {
      const genreArr = String(genre).split(',').map((g: string) => g.trim()).filter(Boolean);
      if (genreArr.length > 0) {
        conditions.push(or(...genreArr.flatMap((g: string) => [contains('genre', g), contains('genres', g)])));
      }
    }

    // STYLE FILTER
    if (style) {
      const styleArr = String(style).split(',').map((s: string) => s.trim()).filter(Boolean);
      if (styleArr.length > 0) {
        conditions.push(or(...styleArr.map((s: string) => contains('styles', s))));
      }
    }

    // PLATFORM FILTER
    if (platform) {
      const platformArr = String(platform).split(',').map((p: string) => p.trim()).filter(Boolean);
      if (platformArr.length > 0) {
        conditions.push(or(...platformArr.map((p: string) => ci('platform', p))));
      }
    }

    // DECADE FILTER
    // The year is stored as the text it was typed as, so the decade lists its years.
    if (decade) {
      const decadeArr = String(decade).split(',').map((d: string) => parseInt(d)).filter((d: number) => !isNaN(d));
      if (decadeArr.length > 0) {
        const years: string[] = [];
        decadeArr.forEach((startYear: number) => {
          for (let y = startYear; y < startYear + 10; y++) years.push(String(y));
        });
        conditions.push(isIn('year', years));
      }
    }

    // FIELD FILTERS
    // Scoped to a selected type: the fields are declared per plugin, so they are
    // meaningless while the collection shows every type at once.
    conditions.push(...buildExtraFieldConditions(fieldFilters, req.query));

    // Scope shared by every "values actually in use" lookup feeding the filter controls.
    // Without a selected type the page spans them all, so the lookup stays unscoped.
    //
    // A share link narrows it the same way it narrows the grid. The values offered by a
    // filter come from items, and a lookup left wide open would name what the link keeps
    // from its visitor: asking for a type the link excludes lands here with no selected
    // plugin, which used to mean "every type" and now means "every type this link shows".
    // Only the half of the shelf the page shows, and what it shows to this viewer: the
    // values of the wishes or of hidden items would otherwise name what the page keeps
    // out, a share link's visitor included.
    const typeScope = (): Filter => and(
      eq('collection', idOf(activeCollectionId)),
      eq('in_wishlist', inWishlist),
      visibilityFilter(res.locals.isCollectionAdmin, settings),
      shareScopeFilter(shareScope),
      selectedPlugin ? pluginKindFilter(selectedPlugin) : all()
    );

    const filterMode = (req.query.filterMode as string) || 'show';
    // 'hide' negates the criteria as a block ("everything except what matches"), then
    // the type is applied on top so the exclusion stays inside the selected type.
    const criteria: Filter = conditions.length === 0 ? all()
      : filterMode === 'hide' ? not(and(...conditions))
        : and(...conditions);

    const query = and(unfilteredQuery, typeFilter, criteria);
    const isNarrowed = conditions.length > 0 || typeFilter.op !== 'all';

    // BUILD SORT
    const buildSort = (): Sort => {
      const extraSort = parseExtraSort(sort as string, extraDefs);
      if (extraSort) return extraSort;

      const sortMap: Record<string, Sort> = {
        'added_desc': [desc('added_at')],
        'added_asc': [asc('added_at')],
        // `title` stays as a tie-breaker: two items whose sort keys are equal ("The Wall"
        // and "Wall") would otherwise come back in whatever order the store felt like.
        'title_asc': [asc('sort_title'), asc('title')],
        'title_desc': [desc('sort_title'), desc('title')],
        'year_desc': [desc('year')],
        'year_asc': [asc('year')],
      };

      // An option the selected type declares for itself (see PluginDefinition.sortOptions).
      const own = sort && selectedPlugin ? sort.match(/^(.*)_(asc|desc)$/) : null;
      const ownOption = own ? selectedPlugin?.sortOptions?.find(o => o.key === own[1]) : undefined;
      if (own && ownOption) {
        const dir = own[2] === 'asc' ? 'asc' : 'desc';
        return [
          ...ownOption.fields.map(field => ({ field, dir: dir as SortDirection })),
          { field: 'sort_title', dir },
          { field: 'title', dir }
        ];
      }

      if (sort && sort.startsWith('artist')) {
        const dir: SortDirection = sort === 'artist_asc' ? 'asc' : 'desc';
        // Every item carries its creator's sort key whatever field its type names it in
        // (core/sortCreators.ts), so this holds across types too. Built like the title's,
        // "The Beatles" files under B; the title then orders one creator's items.
        return [{ field: 'sort_creator', dir }, { field: 'sort_title', dir }, { field: 'title', dir }];
      }

      return sortMap[sort || ''] || [desc('added_at')];
    };

    const itemSort = buildSort();

    if (orderOnly) return { itemQuery: query, itemSort };

    const totalItems = await db.items.count(query);

    // UNIQUE TITLES
    // The same work owned in several formats (a film on Blu-ray and 4K, a book in
    // paperback and hardcover) is several items but one work, so a plain item count
    // overstates how many distinct works the collection holds. Grouped on the normalized
    // title plus the creator, the same pair the "other formats" block on the detail page
    // matches on, so the two agree: editions of one work fold together, while a remake
    // stays apart through its different director/creator. The year is deliberately not
    // used - it belongs to the edition (a reissue, a new pressing), not to the work.
    //
    // The all-types view has no single creator field, so each item keys on its OWN type's
    // creator field. That keeps the all-types number equal to the sum of the per-type
    // counts: two different-type items sharing a title stay apart.
    //
    // Skipped entirely when there are 0 or 1 items: the count then equals the item count
    // and the badge hides anyway, so there is no reason to pay for it.
    //
    // A failure here only costs the badge (it then equals the item count and hides),
    // never the page.
    let uniqueTitles: number = totalItems;
    if (totalItems > 1) {
      try {
        uniqueTitles = await db.items.countDistinctWorks(query, { selected: selectedPlugin, plugins: enabledPlugins });
      } catch (aggErr: any) {
        console.error('Unique titles count error:', aggErr.message);
      }
    }

    // A code scanned from the filter bar names one item more often than not: open it
    // rather than showing a list of one. Anything else falls through to the list.
    if (req.query.scanned && totalItems === 1 && !isPartialRequest(req)) {
      const hit: any = await db.items.findOne(query, { fields: ['_id', 'kind'] });
      const hitPlugin = hit ? registry.getByKind(hit.kind) : undefined;
      if (hit && hitPlugin) {
        res.redirect(`${hitPlugin.routePrefix}/${hit._id}`);
        return null;
      }
    }

    const found = await db.items.find(query, { sort: itemSort, skip: (page - 1) * limit, limit });

    // How the page is drawn. Three sources, narrowest first: the view selector says so
    // outright, then the user's chosen default view, then the one this browser last
    // used. A default set in the settings outranks the cookie on purpose - that is what
    // makes it a default rather than a one-off, and leaving it on "last used" is how a
    // user asks for the cookie to keep deciding.
    //
    // Resolved here rather than with the sort and the page size, because a view that
    // draws something other than one page of items needs the finished query and ordering
    // to build its own. Resolved through the registry before it is stored, so an id that
    // does not exist, or one that no longer applies to this page, cannot come back from
    // the cookie on every later request.
    const viewContext: CollectionViewContext = { req, res, inWishlist, itemQuery: query, itemSort, unfilteredQuery, isNarrowed };
    const availableViews = await viewRegistry.getAvailable(viewContext);
    const activeView = viewRegistry.resolve(
      req.query.view || req.user?.homeView || req.cookies.viewPref,
      availableViews
    );
    if (req.query.view === activeView.id) {
      res.cookie('viewPref', activeView.id, { maxAge: 365 * 24 * 60 * 60 * 1000 });
    }

    // A holder stands in for what it holds: several seasons and the show says so on its
    // card, a single one and that season takes the place outright. Applied after the
    // query, so a show still sorts and paginates on its own title.
    const albums = await resolveShelfItems(found, res);

    // DYNAMIC FILTER MAP FROM REGISTRY
    // Read off the decorated registry, not the bare one: the collection's own
    // customization lives there, and the format order it may carry has to reach the
    // filter bar the same way it reaches the form select.
    const filterMap: Record<string, { id: string; label: string }[]> = {};
    for (const plugin of enabledPlugins) {
      const customized = res.locals.registry.get(plugin.id) || plugin;
      const scopedFormats: string[] | null = shareScopedPluginIds
        ? (shareScope.find((s: any) => s.pluginId === plugin.id)?.formats || [])
        : null;
      const allowedFormats = scopedFormats && scopedFormats.length > 0 ? new Set(scopedFormats) : null;
      filterMap[plugin.id] = customized.formats
        .filter((f: any) => !allowedFormats || allowedFormats.has(f.value))
        .map((f: any) => ({
          id: f.value,
          label: req.t(f.label)
        }));
    }

    // DYNAMIC ARTIST LIST
    const showCreatorFilter = filterShown(CORE_FILTER_IDS.creator);
    const artistList = await (async () => {
      if (!showCreatorFilter) return [];
      // Per-plugin below, which a link scoped to a whole type already covers; the share
      // scope is for the one scoped to some of its formats, where the kind alone would
      // still offer the names behind the formats it left out.
      const base = and(
        eq('collection', idOf(activeCollectionId)),
        eq('in_wishlist', inWishlist),
        shareScopeFilter(shareScope)
      );
      if (!type || type === 'all') {
        const results = await Promise.all(enabledPlugins.map(plugin =>
          db.items.distinct(plugin.creatorField, and(base, notIn(plugin.creatorField, ['', null])))
        ));
        return [...new Set(results.flat())].filter(Boolean).sort();
      } else {
        const plugin = enabledPlugins.find(p => p.id === type);
        if (!plugin) return [];
        return (await db.items.distinct(plugin.creatorField, and(
          base, pluginKindFilter(plugin), notIn(plugin.creatorField, ['', null])
        ))).sort();
      }
    })();

    // Who has the items of this page that are away, so a card can say so.
    const awayItems = awayFilterOffered ? await outByItem(activeCollectionId, albums.map(a => a._id)) : new Map();

    const albumsFormatted = albums.map(item => {
      const plugin = registry.getByKind(item.kind as any);
      return plugin ? plugin.formatForView(item) : item;
    });

    // Where things are kept spans every type, so this one is not scoped by the selected
    // type. A share link gets none of it: the control is not drawn for a visitor, and the
    // values that would fill it are not read either.
    const locations = res.locals.isShareView ? [] : await shelfChoices(activeCollectionId);

    // Scoped to the selected type, so a type never offers another type's values (and the
    // view drops a control entirely once its list comes back empty, which is also how a
    // filter the collection switched off stays out of the bar without being read).
    const genresList = filterShown(CORE_FILTER_IDS.genre)
      ? await Promise.all([
        db.items.distinct('genres', and(typeScope(), notIn('genres', ['', null]))),
        db.items.distinct('genre', and(typeScope(), notIn('genre', ['', null])))
      ])
      : [];
    const genres = [...new Set(genresList.flat())].filter(Boolean).sort();

    const styles = filterShown(CORE_FILTER_IDS.style)
      ? await db.items.distinct('styles', and(typeScope(), notIn('styles', ['', null])))
      : [];
    styles.sort();

    const platforms = filterShown(CORE_FILTER_IDS.platform)
      ? oneSpellingEach(await db.items.distinct('platform', and(typeScope(), notIn('platform', ['', null, 'other']))))
      : [];
    platforms.sort();

    // The decade filter only makes sense where something actually carries a year
    const hasYear = filterShown(CORE_FILTER_IDS.decade)
      && await db.items.exists(and(typeScope(), notIn('year', ['', null])));

    // Filter and sort labels follow the selected type's own wording ("Fabricant",
    // "Réalisateur"...) instead of the music-flavoured default.
    const creatorDef = selectedPlugin
      ? selectedPlugin.formFields.find(f => f.name === selectedPlugin.creatorField)
      : undefined;
    const creatorFilterLabel = creatorDef
      ? req.t(creatorDef.label, { defaultValue: creatorDef.label })
      : '';

    // Labels from a plugin's code are catalogue keys, while the ones a collection typed
    // in the Customize panel are plain words (see isTranslationKey).
    const shownLabel = (value: string) => (isTranslationKey(value) ? req.t(value, { defaultValue: value }) : value);

    // Filter controls for the selected type's fields. Picker filters offer the values
    // actually stored (a select uses its declared options instead, so an option nobody
    // used yet is still selectable and shows its label).
    const queryString = (key: string) => (typeof req.query[key] === 'string' ? req.query[key] : '');
    const extraFilters = await Promise.all(
      fieldFilters.map(async (field) => {
        const control = {
          name: field.name,
          label: field.labelPart ? req.t(field.label, { part: shownLabel(field.labelPart), interpolation: { escapeValue: false } }) : shownLabel(field.label),
          type: field.type,
          // "Filled in" and "empty" mean nothing for a plugin field that falls back to a
          // default: every item reads as one of its values.
          offerPresence: !(field.native && field.default !== undefined && field.default !== ''),
          kind: isRangeFilter(field) ? 'range' : (field.type === 'boolean' ? 'boolean' : 'picker'),
          param: filterParam(field),
          paramFrom: filterParam(field, 'from'),
          paramTo: filterParam(field, 'to'),
          // Strings only, like the query builder: a repeated param arrives as an array,
          // narrows nothing, and must not show up as an active filter either.
          value: queryString(filterParam(field)),
          from: queryString(filterParam(field, 'from')),
          to: queryString(filterParam(field, 'to')),
          choices: [] as { value: string; label: string }[]
        };

        if (field.type === 'select') {
          control.choices = (field.options || []).map(o => ({ value: o.value, label: shownLabel(o.label) }));
        } else if (isPickerFilter(field)) {
          const path = filterPath(field);
          const values = await db.items.distinct(path, and(typeScope(), notIn(path, ['', null])));
          control.choices = values
            .filter((v: any) => typeof v === 'string' || typeof v === 'number')
            .map((v: any) => String(v))
            .sort()
            .slice(0, 200)
            .map((v: string) => ({ value: v, label: v }));
        }

        return control;
      })
    );

    const viewModel: Record<string, any> = {
      albums: albumsFormatted,
      totalItems,
      uniqueTitles,
      totalPages: Math.ceil(totalItems / limit),
      currentPage: page,
      queryLimit: limit,
      currentType: type || 'all',
      // The types a scoped share link shows, for the type pills to offer no others.
      shareTypeIds: shareScopedPluginIds ? [...shareScopedPluginIds] : null,
      currentFormat: format || 'all',
      querySearch: trimmedSearch,
      queryLocation: res.locals.isShareView ? '' : (location || ''),
      queryAway: awayFilter,
      queryDuplicates: duplicatesFilter,
      duplicatesOffered,
      awayFilterOffered,
      awayItems,
      queryGenre: genre || '',
      queryStyle: style || '',
      queryPlatform: platform || '',
      queryArtist: trimmedArtist,
      queryDecade: decade || '',
      filterMode,
      queryFilterMode: filterMode,
      // Tells an empty page apart from an empty result: the wishlist keeps its
      // "nothing here yet" invitation for a shelf that really is empty, and falls
      // back to the plain grid when a filter is what emptied it. The selected type
      // counts as one even though it lands on `typeFilter` instead of the criteria
      // above, or picking a type the shelf holds none of would take away the
      // controls needed to leave it.
      hasActiveFilters: conditions.length > 0 || (!!type && type !== 'all'),
      currentSort: sort,
      filterMap,
      artistList,
      locations,
      genres,
      styles,
      platforms,
      hasYear,
      creatorFilterLabel,
      pluginSortOptions: (selectedPlugin?.sortOptions || []).map(o => ({ key: o.key, label: req.t(o.label) })),
      // Sorting on a user-defined field does not depend on whether it is filtered on.
      extraSortOptions: extraDefs.filter(isFilterable).map(f => ({ key: extraSortKey(f), label: f.label })),
      showCreatorFilter,
      extraFilters,
      extraAny: EXTRA_ANY,
      extraNone: EXTRA_NONE,
      user: res.locals.user,
      settings,
      activeView,
      collectionViews: availableViews
    };

    // Only the view being rendered gets to add to the page, so a view nobody is
    // looking at costs nothing. It reads what is already there, which is how it
    // reaches the filters the page resolved above.
    if (activeView.buildData) {
      Object.assign(viewModel, await activeView.buildData(viewContext, viewModel));
    }

    return viewModel;
  } catch (err: any) {
    console.error("Collection page loading error:", err.message);
    if (orderOnly) return null;
    res.status(500).send(req.t('errors.generic_server_error'));
    return null;
  }
}

/**
 * The items before and after one in the listing it was opened from (`listing`, the
 * same-site path the item page keeps to go back), in that listing's order and through
 * its filters, its pages followed on. Only the collection and the wishlist are listings
 * here; any other page, or one that no longer holds the item, gives null.
 */
export async function listingNeighbors(req: any, res: any, listing: string, itemId: string): Promise<{
  prev: { href: string; title: string } | null;
  next: { href: string; title: string } | null;
  position: number;
  total: number;
} | null> {
  let url: URL;
  try {
    url = new URL(listing, 'http://listing.invalid');
  } catch {
    return null;
  }
  const path = BASE_URL && url.pathname.startsWith(BASE_URL) ? url.pathname.slice(BASE_URL.length) : url.pathname;
  const inWishlist = path === '/wishlist';
  if (!inWishlist && path !== '/collection') return null;
  // The wishlist is for members, and for a share link that opens it.
  if (inWishlist && wishlistHiddenFromViewer(res)) return null;

  // The listing's own request, its parameters in place of the item page's ones. The
  // query is a getter of the request, hence a property of its own rather than a value.
  // A parameter given twice keeps its first value.
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams) if (!(key in query)) query[key] = value;
  const listingReq = Object.create(req);
  Object.defineProperty(listingReq, 'query', { value: query });
  let items: any[];
  try {
    const order = await buildShelfView(listingReq, res, inWishlist, true);
    if (!order) return null;
    items = await db.items.find(order.itemQuery, { sort: order.itemSort, fields: ['_id', 'kind', 'title'] });
  } catch (err: any) {
    // Only the steps are lost, never the item page.
    console.error('Listing neighbors error:', err.message);
    return null;
  }
  const index = items.findIndex(i => String(i._id) === String(itemId));
  if (index === -1) return null;
  const link = (item: any) => {
    // Items from before types belong to the plugin claiming them.
    const plugin = item && (registry.getByKind(item.kind)
      || (item.kind === undefined ? registry.getAll().find(p => p.matchesLegacyItems) : undefined));
    if (!plugin) return null;
    return { href: `${plugin.routePrefix}/${item._id}?from=${encodeURIComponent(listing)}`, title: String(item.title || '') };
  };
  return { prev: link(items[index - 1]), next: link(items[index + 1]), position: index + 1, total: items.length };
}

// How many labels one sheet may hold. Not a storage limit but a latency one: every
// box is a code rendered in-process, and Node renders them on the one thread that also
// serves everyone else, so a sheet is deliberately capped at a plausible print run
// (measured: ~2.3s of blocked event loop for 200 QR codes).
const MAX_SHEET_LABELS = 200;

// How many explicit selections one request may delete. Not a latency cap like the label
// sheet above but a blast-radius one: the grid only ever ticks what one page shows, so a
// payload past this is not something the UI can produce.
const MAX_BULK_DELETE_SELECTION = 500;

// Bulk/sheet QR labels for a set of items picked on the collection page. Generic
// rather than per-plugin: a mixed-type collection page can select items across
// kinds in one go, so each item resolves its own plugin individually below.
// Saves what the collection page shows now as a named view for every member.
router.post('/collection/saved-filters', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const collectionId = res.locals.activeCollectionId;
    const current = savedFiltersOf(res.locals.settings);
    if (current.length >= MAX_SAVED_FILTERS) return res.status(400).json({ success: false, error: 'too_many' });
    const entry = newSavedFilter(req.body?.name, req.body?.query);
    if ('error' in entry) return res.status(400).json({ success: false, error: entry.error });
    await db.settings.updateOne(eq('collection', idOf(collectionId)), { set: { savedFilters: [...current, entry] } }, { upsert: true });
    res.json({ success: true, filter: entry });
  } catch (err: any) {
    console.error('Saved filter error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

router.post('/collection/saved-filters/:id/delete', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const current = savedFiltersOf(res.locals.settings);
    const kept = current.filter(f => f.id !== String(req.params.id));
    if (kept.length === current.length) return res.status(404).json({ success: false, error: 'not_found' });
    // The view's navbar shortcut goes with it, so the studio does not count a shortcut
    // nothing draws any more against the number a collection can pick.
    const shortcutId = VIEW_SHORTCUT_PREFIX + String(req.params.id);
    const shortcuts: unknown = res.locals.settings?.navbarShortcuts;
    const set: Record<string, any> = { savedFilters: kept };
    if (Array.isArray(shortcuts) && shortcuts.includes(shortcutId)) {
      set.navbarShortcuts = shortcuts.filter(id => id !== shortcutId);
    }
    await db.settings.updateOne(eq('collection', idOf(res.locals.activeCollectionId)), { set });
    res.json({ success: true });
  } catch (err: any) {
    console.error('Saved filter delete error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

router.post('/collection/labels', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) {
      return res.redirect('/collection');
    }

    const rawIds = req.body?.ids;
    const idList: string[] = Array.isArray(rawIds) ? rawIds : (rawIds ? [rawIds] : []);
    const ids = idList
      .filter(isId)
      .slice(0, MAX_SHEET_LABELS);

    if (ids.length === 0) {
      return res.redirect('/collection');
    }

    // Same restrictions the grid the selection was made in already applies: an id
    // reaching this route by hand must not print what browsing cannot reach.
    const query = and(isIn('_id', ids), shelfFilter({
      collectionId: activeCollectionId,
      inWishlist: false,
      isAdmin: res.locals.isCollectionAdmin,
      settings: res.locals.settings
    }));

    // Sorted the way the grid sorts by default, so the sheet comes out in the order
    // the boxes were ticked in rather than in whatever order the store returns a list.
    const picked = await db.items.find(query, { sort: [asc('sort_title')] });

    // One code type for the whole sheet, picked once by the caller: a mixed sheet
    // (some boxes QR, some barcode) would be confusing to scan through, so a barcode
    // sheet skips items with no barcode value rather than falling back to QR per item.
    const codeType: 'qr' | 'barcode' = req.body?.type === 'barcode' ? 'barcode' : 'qr';

    const labels = (await Promise.all(picked.map(async (item: any) => {
      const plugin = registry.getByKind(item.kind);
      if (!plugin) {
        // A kind whose module got disabled since the item was added: skip it
        // rather than fail the whole sheet over one stale item.
        console.warn(`[LABELS] Skipping item ${item._id}: no plugin for kind "${item.kind}"`);
        return null;
      }

      if (codeType === 'barcode') {
        // Trimmed: a barcode field holding only spaces encodes into a valid but
        // meaningless symbol, which prints as a label nobody can act on.
        const barcodeValue = (item.barcode || '').trim();
        if (!barcodeValue) {
          console.warn(`[LABELS] Skipping item ${item._id}: no barcode value for a barcode sheet`);
          return null;
        }
        const barcodeDataUrl = await generateBarcodeDataUrl(barcodeValue);
        if (!barcodeDataUrl) {
          console.warn(`[LABELS] Skipping item ${item._id}: barcode generation failed`);
          return null;
        }
        return { item: plugin.formatForView(item), plugin, codeDataUrl: barcodeDataUrl };
      }

      const url = `${getPublicProtocol(req)}://${req.get('host')}${BASE_URL}${plugin.routePrefix}/${item._id}`;
      const qrDataUrl = await QRCode.toDataURL(url, { width: 320, margin: 1 });
      return { item: plugin.formatForView(item), plugin, codeDataUrl: qrDataUrl };
    }))).filter(Boolean);

    // A barcode sheet whose every item turned out to have no barcode still gets a
    // page: the sheet opens in a new tab, and silently landing back on the collection
    // there reads as the print having failed for no reason.
    res.render('label-sheet', { labels, codeType, user: res.locals.user });
  } catch (err: any) {
    console.error('Bulk label error:', err.message);
    res.status(500).send(req.t('errors.generic_server_error'));
  }
});

// Bulk deletion for the collection page selection mode.
router.post('/api/collection/delete-selected', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) {
      return res.status(400).json({ success: false, error: req.t('errors.generic_server_error') });
    }

    const rawIds = req.body?.ids;
    const idList: any[] = Array.isArray(rawIds) ? rawIds : (rawIds ? [rawIds] : []);
    // Deduplicated before the cap is measured, so a payload that repeats the same card
    // is not refused for a size it does not really have.
    const selectedIds = Array.from(new Set(
      idList.filter(isId)
    ));

    if (selectedIds.length === 0) {
      return res.status(400).json({ success: false, error: req.t('errors.not_found') });
    }

    // Refused rather than trimmed to the cap: a label sheet that prints its first 200
    // boxes is still a usable sheet, whereas a delete that silently drops part of the
    // selection would report a success the user has no way to check.
    if (selectedIds.length > MAX_BULK_DELETE_SELECTION) {
      return res.status(400).json({
        success: false,
        error: req.t('collection.delete_selected_too_many', { max: MAX_BULK_DELETE_SELECTION })
      });
    }

    // Mirror the same visibility/module/containment restrictions as the shelf page:
    // a handcrafted request must not delete items that are not reachable there.
    const query = and(isIn('_id', selectedIds), shelfFilter({
      collectionId: activeCollectionId,
      // Taken from the wishlist when the selection was made there.
      inWishlist: req.body?.wishlist === true,
      isAdmin: res.locals.isCollectionAdmin,
      settings: res.locals.settings
    }));

    const itemIds = (await db.items.find(query, { fields: ['_id'] })).map((item: any) => item._id);
    if (itemIds.length === 0) {
      return res.status(404).json({ success: false, error: req.t('errors.not_found') });
    }

    await deleteItemsAndContents(itemIds);

    // 'deleted' counts the ticked cards that went, not the documents removed: contents
    // leave with their holder and were never selectable on their own, so counting them
    // would report more deletions than there were boxes. 'failed' is what the selection
    // asked for and did not get: hidden by a visibility rule, or already gone.
    const deleted = itemIds.length;
    const failed = selectedIds.length - deleted;
    res.json({ success: true, deleted, failed });
  } catch (err: any) {
    console.error('Bulk delete selected error:', err.message);
    res.status(500).json({ success: false, error: req.t('errors.generic_server_error') });
  }
});

// Create a collection as an ordinary member. Gated on the instance-wide toggle and
// per-user quota (utils/instanceSettings.ts); instance admins bypass both and also
// have the richer /admin/collections/create path. The creator becomes 'admin' of what
// they create, which grants them the collection admin page, its settings and members.
router.post('/collection/create', requireAuth, async (req: any, res: any) => {
  try {
    // Re-checked server-side: the UI hides the entry points, but the toggle may have
    // been switched off (or the quota filled from another tab) since the page was rendered.
    const verdict = await checkCollectionCreation(req.user);
    if (verdict !== 'ok') {
      return res.redirect(verdict === 'quota' ? '/?msg=error_collection_quota' : '/?msg=error_collection_forbidden');
    }

    const name = (req.body.name || '').trim().slice(0, 60);
    if (!name) {
      return res.redirect('/?msg=error_collection_name');
    }

    const collection = await db.collections.create({
      name,
      slug: await generateUniqueSlug(name),
      createdBy: req.user._id,
      isDefault: false,
      shelvesSeeded: true,
      members: [{ user: req.user._id, role: 'admin' }]
    });

    // Land the user in the collection they just created rather than leaving them on
    // whatever they were browsing (for a first-time user, on the no-collection page).
    await setActiveCollection(req, collection._id);

    console.log(`[COLLECTION] ${req.user.email} created "${collection.name}" (${collection._id})`);
    res.redirect('/?msg=collection_created');
  } catch (err: any) {
    console.error('Collection self-create error:', err.message);
    res.redirect('/?msg=error_collection_name');
  }
});

// Switch the user's active collection. Requires membership: without this check,
// a signed-in user could switch into and browse any collection by guessing its id.
router.post('/collection/switch', requireAuth, async (req: any, res: any) => {
  const back = req.get('Referer') || '/';
  try {
    const { collectionId } = req.body;
    if (!isId(collectionId)) {
      return res.redirect(back);
    }

    const target = await db.collections.findOne(and(eq('_id', collectionId), eq('members.user', idOf(req.user._id))));
    if (!target) {
      return res.redirect(back);
    }

    await setActiveCollection(req, target._id);

    console.log(`[COLLECTION] ${req.user.email} switched to "${target.name}" (${target._id})`);

    // Only follow redirectTo if it's a same-site path (see safeReturnPath: "//host" and
    // "/\host" both leave the site).
    res.redirect(safeReturnPath(req.body.redirectTo) || back);
  } catch (err: any) {
    console.error("Collection switch error:", err.message);
    res.redirect(back);
  }
});

export default router;
