import { escapeHtml, renderLinks } from '../markdown';
import express, { Router } from 'express';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { PluginDefinition } from '../types';
import { BASE_URL } from '../../config/constants';
import { requireAuth, requireAuthOrShareView, requireCollectionRole } from '../../middleware/authMiddleware';
import { quickAddChoice } from '../quickAdd';
import { parseGenresAndStyles, isBarcodeQuery, lookupBarcodeTitle, searchWithTitleFallback, searchWithGuess, editStamp, syncStamp, safeReturnPath, confirmPathFor, getPublicProtocol, generateBarcodeDataUrl, isItemSubPage, buildCopySeed, NotFoundActionError } from '../helpers';
import { listingNeighbors } from './collectionRoute';
import { anyEditionPatch, namesEdition } from '../anyEdition';
import { DEFAULT_PLACEHOLDER_IMAGE } from '../placeholderImage';
import { alignImagesAfterRefresh, imagesForItem, imagesFromForm, ItemImageValidationError, MAX_ITEM_IMAGES, MAX_ITEM_IMAGE_BYTES } from '../itemImages';
import { deleteUnusedManagedItemImages } from '../itemImageStorage';
import { getExtraFields, toFieldDefinitions } from '../pluginExtraFields';
import { buildFieldSuggestions } from '../fieldSuggestions';
import { resolveShelfLocation } from '../shelfStore';
import { findWishlistDuplicate } from '../wishlistDuplicate';
import { requestCardData } from '../requests';
import { deleteItemsAndContents, moveContentsToWishlist } from '../../utils/itemHelpers';
import { visibilityFilter, shareScopeFilter, pluginKindFilter, isWithinShareScope, wishlistHiddenFromViewer } from '../../utils/visibilityHelper';
import { db } from '../db';
import { and, eq, Filter, isIn, missing, not, ne, or } from '../db/filter';
import { idOf, isId } from '../db/ids';
import { isValidationError, validationMessages } from '../db/errors';
import { hasSearch, searchableSources, resolveSource, canRefresh, refreshPatchFor, sourceForItem, legacySource, isLinkedToSource } from '../sources';
import { resolveBarcodeWithAi } from '../ai/barcode';
import { resolveCardScanWithAi } from '../ai/cardScan';
import { identifyFromPhoto } from '../ai/photo';
import { IdentificationGuess } from '../ai/identify';
import { isAcceptedImage } from '../ai/images';
import { getAiConfig, isAiReady } from '../ai/instance';
import { isAiConfigured } from '../ai/config';
import { noticeWish } from '../wishlistNotices';
import { metadataLanguage } from '../metadataLanguage';
import { offeredSourceValues, trackOwnerEdits } from '../keptFields';
import { memberWishesFor } from '../memberWishes';
import { ownedCopiesFor } from '../ownedCopies';
import { parseRows, rowColumns } from '../rowsField';
import { cleanCondition, conditionPartsFor, conditionScale, kindOf, partsForKind, sameCondition } from '../copyCondition';
import { copyInSameState } from '../sameStateCopy';
import { areOtherEditions } from '../editionId';
import { EXTRA_FORMATS_FIELD, parseExtraFormats } from '../extraFormats';
import { contentsOf, itemHref } from '../insideItems';
import { copyItemImagesSoon } from '../imageDownload';
import { registry } from '../registry';
import { forShareView } from '../cardFields';
import { trackImport } from '../importJobs';

/**
 * Names what was just saved in the path an add comes back to, so the add page can say so.
 * It is the one place that needs telling: the collection listing shows the new item itself,
 * while the add page someone scanning is sent back to looks untouched otherwise.
 *
 * `qty` rides along only when the add landed on an item already there, which while working
 * through a stack is the thing worth noticing.
 */
function withAddedNotice(path: string, title: string, mergedQuantity: number | null, toWishlist = false): string {
  const [base, existingQuery] = path.split('?');
  const params = new URLSearchParams(existingQuery || '');
  params.set('added', title || '');
  if (mergedQuantity && mergedQuantity > 1) params.set('qty', String(mergedQuantity));
  if (toWishlist) params.set('wish', '1');
  return `${base}?${params.toString()}`;
}

// How long the search's go-ahead for a self-submitting confirm page stays valid: the
// redirect is followed at once, so anything slower is not that redirect.
const INSTANT_ADD_TTL_MS = 2 * 60 * 1000;

/**
 * Lets exactly one confirm page submit itself, the one this session's own search just
 * redirected to. A self-submitting page is an add nobody clicks, so reaching it has to take
 * more than a URL: without the token, any other site could send a signed-in user to a
 * confirm link asking for it and have the item added under their name.
 */
function issueInstantAddToken(req: any, pluginId: string): string {
  const token = crypto.randomBytes(16).toString('hex');
  if (req.session) req.session.instantAdd = { token, pluginId, expires: Date.now() + INSTANT_ADD_TTL_MS };
  return token;
}

/** True once per token issued above, for the plugin it was issued for. */
function consumeInstantAddToken(req: any, pluginId: string, token: unknown): boolean {
  const issued = req.session?.instantAdd;
  if (!issued || typeof token !== 'string' || !token) return false;
  delete req.session.instantAdd;
  return issued.token === token && issued.pluginId === pluginId && Date.now() <= issued.expires;
}

/** What the person asking may see of the active collection. */
const visibleTo = (res: any): Filter => visibilityFilter(res.locals.isCollectionAdmin, res.locals.settings);

export function createItemRoutes(plugin: PluginDefinition): Router {
  const router = express.Router();

  // EXTERNAL SEARCH
  if (hasSearch(plugin)) {
    // GET /add-{type} -> render 'add' page
    router.get(`/add-${plugin.id}`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      try {
        const formatParam = req.query.format as string || req.query.type as string;
        res.render('add', {
          results: null,
          searchType: formatParam || plugin.id,
          // What the add this page was returned to saved (see withAddedNotice), since
          // nothing else on the page would show it.
          addedTitle: typeof req.query.added === 'string' ? req.query.added : '',
          addedQuantity: parseInt(String(req.query.qty || ''), 10) || 0,
          user: res.locals.user,
          currentType: `add-${plugin.id}`,
          sources: searchableSources(plugin, res.locals.settings),
          activeSource: resolveSource(plugin, null, res.locals.settings)?.id || '',
          aiPhotoSearch: await isAiReady(),
          plugin
        });
      } catch (err: any) {
        console.error(`Error loading search page for ${plugin.id}:`, err.message);
        res.status(500).send(req.t('errors.generic_server_error'));
      }
    });

    // POST /search-{type} -> search results
    router.post(`/search-${plugin.id}`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      const { query, type, year, country, genre_filter, label_filter } = req.body;
      const rawQuery = typeof query === 'string' ? query.trim() : '';
      // Every render of the page below offers the photo search again.
      res.locals.aiPhotoSearch = await isAiReady();
      // What a model identified, searched with its creator first (see searchWithGuess).
      // A photo search posts its answer back with the form: the title in the box, the
      // creator alongside. A barcode nothing else knew gets one further down.
      let guess: IdentificationGuess | null = null;
      const fromPhoto = req.body.guess_from === 'photo' && !!rawQuery;
      if (fromPhoto) {
        const creator = typeof req.body.guess_creator === 'string' ? req.body.guess_creator.trim() : '';
        guess = { title: rawQuery, creator, year: '', confidence: 1 };
      }
      // The fields the plugin's own search form partial adds, as strings only. Every
      // render of the page below hands them back, so the partial shows them as picked.
      const searchFields: Record<string, string> = {};
      for (const name of plugin.searchFormFields || []) {
        const value = req.body[name];
        if (typeof value === 'string' && value.trim()) searchFields[name] = value.trim();
      }
      res.locals.searchFields = searchFields;
      // Which database to ask. The form only offers the picker when the plugin has more
      // than one configured, so most searches arrive without it and take the default.
      const source = resolveSource(plugin, req.body.source, res.locals.settings);
      const sources = searchableSources(plugin, res.locals.settings);
      let searchQuery = rawQuery;
      // A search run after a scan posts the code back (hidden field in add.ejs), so
      // correcting the product name by hand no longer detaches it from the saved item.
      const postedBarcode = String(req.body.scanned_barcode || '');
      let scannedBarcode = isBarcodeQuery(postedBarcode) ? postedBarcode.replace(/[- ]/g, '') : '';
      // Set only when this request resolved a barcode: the fallback below rewrites a
      // seller's product name, never what the user typed themselves.
      let resolvedTitle = '';
      // Scan mode, and a query the chosen source reads as one exact item (an ISBN for
      // Hardcover) rather than a description. However the search turns out the box goes
      // back empty, so the next scan does not type itself onto the end of this one.
      const exactIdentifier = res.locals.settings?.instantAdd === true
        && !!source?.exactQuery?.(rawQuery);
      // The same code, kept for the manual entry link: a provider that has never heard of
      // this ISBN is the usual reason to type a book in by hand, and the number is the one
      // field on that form nobody can look up. Stored without the hyphens it may have been
      // typed with, so it matches how an item added through a provider records its own.
      const identifierCode = exactIdentifier ? rawQuery.replace(/[- ]/g, '') : '';

      try {
        // Scanned barcode: resolve to a product title via UPC lookup first
        if (plugin.supportsBarcodeSearch && isBarcodeQuery(rawQuery)) {
          const { barcode, title } = await lookupBarcodeTitle(rawQuery, plugin.barcodeNoiseTerms);
          scannedBarcode = barcode;

          // UPCitemdb's free tier is 100 lookups a day per IP, so a null title covers an
          // unknown code and an exhausted quota alike. The AI assist, when configured, turns
          // the digits into a search for the plugin's own source; off or failing, the
          // barcode is reported unknown exactly as before.
          if (!title) guess = await resolveBarcodeWithAi(barcode, plugin.id);
          if (!title && !guess) {
            // Searching the digits themselves cannot match: these providers index titles,
            // not barcodes. Say the barcode is unknown rather than show an empty result
            // list, which reads as "you don't own this" instead of "I couldn't look it up".
            return res.render('add', {
              results: [],
              error: req.t('add_vinyl.barcode_not_found'),
              searchType: type || plugin.id,
              searchQuery: rawQuery,
              scanned_barcode: barcode,
              user: res.locals.user,
              currentType: `add-${plugin.id}`,
              sources,
              activeSource: source?.id || '',
              plugin
            });
          }
          searchQuery = title || '';
          resolvedTitle = title || '';
        }
        // A guess is shown and handled like a resolved product name: never added on its
        // own, and put back in the box when nothing matched so it can be corrected.
        if (guess) resolvedTitle = guess.title;

        const settings = res.locals.settings;
        if (!source) {
          // Every source the plugin declares is missing its credentials. Nothing to ask,
          // and nothing the user can do about it from here.
          return res.render('add', {
            results: [],
            error: req.t('errors.api_error', { provider: req.t(plugin.label) }),
            searchType: type || plugin.id,
            searchQuery: rawQuery,
            resolvedTitle,
            scanned_barcode: scannedBarcode,
            user: res.locals.user,
            currentType: `add-${plugin.id}`,
            sources,
            activeSource: '',
            plugin
          });
        }

        const runSearch = (q: string) => source.search(q, {
          ...searchFields,
          type: type || plugin.id,
          year,
          country,
          genre_filter,
          label_filter,
          language: metadataLanguage(req),
          // Pass the plugin's own settings so the provider stays the only one that knows its option keys
          pluginSettings: settings?.pluginSettings?.[plugin.id] || {}
        });

        let results;
        if (guess) {
          const attempt = await searchWithGuess(guess, runSearch);
          results = attempt.results;
          searchQuery = attempt.query;
        } else if (resolvedTitle) {
          const attempt = await searchWithTitleFallback(resolvedTitle, runSearch);
          results = attempt.results;
          searchQuery = attempt.query;
        } else {
          results = await runSearch(searchQuery);
        }

        // Whether the source the person asked missed an exact identifier, before any
        // fallback source gets to answer for it.
        const primaryIdentifierMissed = results.length === 0 && !guess && !resolvedTitle
          && !!source.exactQuery?.(searchQuery);

        // A code the chosen source does not know may well be known elsewhere: Hardcover
        // misses many books printed outside the US that Open Library has. The plugin's other
        // sources that read the same code are asked in turn, and the page says where the
        // results came from. Never for a text query: an empty list there is an answer, not a
        // gap.
        let answering = source;
        if (primaryIdentifierMissed) {
          for (const other of sources.filter(s => s.id !== source.id && s.exactQuery?.(searchQuery))) {
            try {
              const found = await other.search(searchQuery, { type: type || plugin.id, language: metadataLanguage(req), pluginSettings: settings?.pluginSettings?.[plugin.id] || {} });
              if (found.length === 0) continue;
              results = found;
              answering = other;
              break;
            } catch (err: any) {
              console.warn(`[SEARCH] ${other.name} fallback failed for ${plugin.id}:`, err.message);
            }
          }
        }

        // What the search box shows on the way back. After a scan the digits are useless
        // there: on a hit it is the query that actually matched, and on a miss the whole
        // product name, which is the thing the user has to correct. An identifier is
        // neither, and leaves the box empty: the code it stood for is named in the notice
        // below instead, which is the only place it is still worth reading.
        const boxQuery = exactIdentifier ? ''
          : resolvedTitle ? (results.length > 0 ? searchQuery : resolvedTitle)
          : rawQuery;

        // The id a result carries only means something next to the database that handed
        // it out, so it travels with it: the confirm link needs to ask the same source
        // for the details, and the item ends up storing the pair.
        for (const result of results) {
          result.source = answering.id;
          result.confirmPath = confirmPathFor(plugin.id, result, { searchType: type, scannedBarcode });
        }
        // Who among the members of the reader's collections wishes for each result.
        const wishes = await memberWishesFor(plugin, req.user?._id, results);
        results.forEach((result: any, index: number) => { result.memberWishes = wishes[index]; });

        // Scan mode: the query named one exact item and one thing came back, so there is
        // nothing to choose between. Straight to the confirm page, which submits itself.
        // Never after a barcode was resolved to a product name: that hit is a guess. The
        // path carries the source and the provider's confirmQuery like a result card does,
        // which is what makes the searched ISBN's edition the one saved.
        const onlyHit = results.length === 1 ? results[0] : undefined;
        if (exactIdentifier && !resolvedTitle && onlyHit?.confirmPath) {
          const path = onlyHit.confirmPath;
          const token = issueInstantAddToken(req, plugin.id);
          return res.redirect(`${path}${path.includes('?') ? '&' : '?'}instant=${token}`);
        }

        // What the collection being added to already holds of each result.
        const owned = await ownedCopiesFor(plugin, {
          id: res.locals.activeCollectionId,
          isAdmin: res.locals.collectionRole === 'admin',
          settings: res.locals.settings
        }, results);
        results.forEach((result: any, index: number) => { result.owned = owned[index]; });

        // The source that was asked could not find this exact identifier. Its optional
        // not-found action gets the chance to offer a recovery, with no source-specific
        // logic here, even when another source found the item.
        const missedIdentifier = primaryIdentifierMissed ? searchQuery.replace(/[- ]/g, '') : null;
        let notFoundAction: { id: string; label: string; description?: string; source: string; identifier: string } | null = null;
        const action = source.notFoundAction;
        if (missedIdentifier && action) {
          try {
            const isAvailable = !action.available || await action.available({ identifier: missedIdentifier, settings, req, t: req.t.bind(req) });
            if (isAvailable) {
              notFoundAction = {
                id: action.id,
                label: action.label,
                ...(action.description ? { description: action.description } : {}),
                source: source.id,
                identifier: missedIdentifier
              };
            }
          } catch (err: any) {
            console.warn(`[SEARCH] Not-found action "${action.id}" availability failed for ${plugin.id}:`, err?.message || err);
          }
        }

        res.render('add', {
          notFoundAction,
          results,
          // Nothing matched a product name the user never got to see: show it instead of
          // the digits so it can be corrected, the barcode rides along with the form. A
          // scanned identifier that found nothing has to say which one, the box it was
          // typed into having been emptied for the next item.
          error: results.length > 0 ? undefined
            : exactIdentifier ? req.t('add.identifier_no_match', { code: rawQuery })
            : fromPhoto ? req.t('add.photo_no_match')
            : resolvedTitle ? req.t('add_vinyl.barcode_no_match')
            : undefined,
          searchType: type || plugin.id,
          searchQuery: boxQuery,
          resolvedTitle,
          identifierCode,
          scanned_barcode: scannedBarcode,
          user: res.locals.user,
          currentType: `add-${plugin.id}`,
          sources,
          // Keep the source the person picked selected for the next search, even when
          // another source had to answer for the identifier.
          activeSource: source.id,
          // Named on the page when another source answered for the one asked.
          fallbackNotice: answering !== source ? req.t('add.found_elsewhere', { missing: source.name, found: answering.name }) : '',
          plugin
        });
      } catch (err: any) {
        console.error(`Search error for ${plugin.id}:`, err.message);
        res.render('add', {
          results: [],
          error: req.t('errors.api_error', { provider: source?.name || req.t(plugin.label) }),
          searchType: type || plugin.id,
          // Emptied here too: a provider that failed is a reason to scan the item again,
          // which needs the box clear as much as a miss does.
          searchQuery: exactIdentifier ? '' : rawQuery,
          resolvedTitle,
          identifierCode,
          scanned_barcode: scannedBarcode,
          user: res.locals.user,
          currentType: `add-${plugin.id}`,
          sources,
          activeSource: source?.id || '',
          plugin
        });
      }
    });

    // POST /add-{type}/not-found-action -> run the missed source's declared not-found
    // action. The body names the action, the missed source/identifier and optional action
    // params; the action is resolved on that source and its availability is checked again
    // here before its handler runs.
    router.post(`/add-${plugin.id}/not-found-action`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      let provider = req.t(plugin.label);
      try {
        const { action: actionId, source: sourceId, identifier: rawIdentifier, params } = req.body || {};
        const known = searchableSources(plugin, res.locals.settings).find(s => s.id === sourceId);
        provider = known?.name || provider;
        const action = known?.notFoundAction;
        if (!known || !action || action.id !== actionId) {
          return res.status(404).json({ success: false, error: req.t('errors.not_found') });
        }
        // Held to what the search page offers the action for: an action may write to a public
        // catalogue, so it never runs on something the source does not read as an identifier.
        const identifier = typeof rawIdentifier === 'string' ? rawIdentifier.replace(/[- ]/g, '') : '';
        if (!identifier || !known.exactQuery?.(identifier)) {
          return res.status(400).json({ success: false, error: req.t('errors.action_unavailable') });
        }
        const ctx = {
          identifier,
          settings: res.locals.settings,
          req,
          t: req.t.bind(req)
        };
        if (action.available && !(await action.available(ctx))) {
          return res.status(403).json({ success: false, error: req.t('errors.action_unavailable') });
        }
        const result = await action.handler(
          ctx,
          params && typeof params === 'object' && !Array.isArray(params) ? params : {}
        );
        res.json({ success: true, ...(result || {}) });
      } catch (err: any) {
        if (err instanceof NotFoundActionError) {
          return res.status(err.status).json({ success: false, error: err.message });
        }
        console.error(`Not-found action error for ${plugin.id}:`, err.message);
        res.status(502).json({ success: false, error: req.t('errors.api_error', { provider }) });
      }
    });

    if (plugin.supportsCardScan) {
      // POST /add-{id}/card-scan -> AI-identify a photographed card, return a search query
      // for this plugin's own source. Companion to the barcode-scan branch above: a single
      // trading card has no scannable retail barcode, so a photo of the card is the input
      // instead. Never saves anything itself: the client fills the query box with the
      // result and submits the normal search-{id} form, so what the user eventually picks
      // always comes from the plugin's real source.
      router.post(`/add-${plugin.id}/card-scan`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
        try {
          const config = await getAiConfig();
          if (!isAiConfigured(config)) {
            return res.status(400).json({ error: req.t('ai.err_not_configured') });
          }
          if (!isAcceptedImage(req.body?.image)) {
            return res.status(400).json({ error: req.t('ai.err_image_rejected') });
          }

          const guess = await resolveCardScanWithAi(req.body.image, plugin.id);
          if (!guess) {
            return res.status(422).json({ error: req.t('ai.err_card_not_recognized') });
          }

          // The set name is the part a vision model most often misreads (a small symbol,
          // easy to guess wrong), and a wrong set name appended to the title actively hurts
          // the search rather than narrowing it. So a guess that includes one is verified
          // against this plugin's real source first, falling back to the bare title -
          // still handed to the same source on submit either way - if that combined guess
          // finds nothing.
          let query = [guess.title, guess.setName].filter(Boolean).join(' ');
          const source = resolveSource(plugin, null, res.locals.settings);
          if (guess.setName && source) {
            // A source that fails here only costs the check: the bare title is the safe query.
            const results = await source.search(query, { type: plugin.id }).catch(() => []);
            if (results.length === 0) query = guess.title;
          }
          res.json({ query });
        } catch (err: any) {
          // The page reads a JSON error; Express's own 500 page would leave it saying nothing.
          console.error(`[AI] Card scan failed (${plugin.id}):`, err.message);
          res.status(502).json({ error: req.t('errors.api_error') });
        }
      });
    }

    // POST /search-{type}/photo -> what the photographed item probably is, for the search
    // form to run. Nothing is searched or saved here: the page posts the answer back
    // through the normal search, so the results still come from the plugin's own source.
    router.post(`/search-${plugin.id}/photo`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      const config = await getAiConfig();
      if (!isAiConfigured(config)) {
        return res.status(400).json({ error: req.t('ai.err_not_configured') });
      }
      const image = req.body?.image;
      if (!isAcceptedImage(image)) {
        return res.status(400).json({ error: req.t('ai.err_image_rejected') });
      }
      try {
        const guess = await identifyFromPhoto(config, image, plugin.id, plugin.creatorField);
        if (!guess) return res.status(422).json({ error: req.t('add.photo_unknown') });
        res.json({ title: guess.title, creator: guess.creator });
      } catch (err: any) {
        console.error(`[ERR] AI photo search for ${plugin.id}:`, err.message);
        res.status(502).json({ error: req.t('ai.err_extract_failed', { error: err.message }) });
      }
    });

    // GET /confirm-{type}/:id -> show details from external API before saving
    router.get(`/confirm-${plugin.id}/:id`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      const externalId = req.params.id;
      const searchTypeHint = req.query.type as string | undefined;
      // The id in the path was handed out by the source the result came from, carried
      // here by the result card. An unknown or dropped one falls back to the plugin's
      // default source, which is what every link predating this carries.
      const source = resolveSource(plugin, req.query.source as string | undefined, res.locals.settings);

      try {
        if (!source) throw new Error('no source configured');

        // The query string is forwarded whole rather than key by key: what a provider needs
        // to narrow a result down is its own business (TMDB asks which season), and the core
        // has no reason to learn the vocabulary of each one.
        const details = await source.getDetails(externalId, {
          ...req.query,
          type: searchTypeHint,
          language: metadataLanguage(req)
        });

        // Where this item is about to come from. Written on the confirm form as a hidden
        // pair so the save handler stores it, which is what lets the item be traced back
        // to the right database later on.
        details.source = source.id;
        details.source_id = String(externalId);
        const activeCollectionId = res.locals.activeCollectionId;

        // Providers return the creator under a generic `creator` key; make sure
        // the plugin-specific field (artist, author, director, developer) is always set
        if (details.creator !== undefined && details[plugin.creatorField] === undefined) {
          details[plugin.creatorField] = details.creator;
        }

        // Barcode scanned on the add page, carried over via query string
        if (req.query.barcode) {
          details.barcode = String(req.query.barcode);
        }

        const suggestions = await buildFieldSuggestions(plugin, activeCollectionId, visibleTo(res), details);
        const genres = await genresInUse(res);

        let existingItemsArray: any[];
        if (plugin.findPotentialDuplicates) {
          existingItemsArray = await plugin.findPotentialDuplicates(activeCollectionId, details);
        } else {
          const exactDuplicate = await plugin.findDuplicate(activeCollectionId, details);
          existingItemsArray = exactDuplicate ? [exactDuplicate] : [];
        }
        // Another pressing of the album gets its own entry: nothing to warn about.
        existingItemsArray = existingItemsArray.filter(item => !areOtherEditions(plugin, item, details));
        existingItemsArray = await filterVisible(existingItemsArray, res);

        const [memberWishes] = await memberWishesFor(plugin, req.user?._id, [details]);

        // A list the item was picked from (a console's games): back goes there, and so
        // does an add in scan mode, ready for the next one from the same page. One of the
        // list's quick-add buttons makes this page save itself and come back there too,
        // the list told it was a quick add (to say what is left to fill in).
        const listReturn = safeReturnPath(req.query.from, req.get('host'));
        const quick = quickAddChoice(req.session, req.query, listReturn);

        res.render('confirm', {
          item: details,
          user: res.locals.user,
          suggestions,
          genres,
          currentType: plugin.collectionType,
          existingItems: existingItemsArray,
          memberWishes,
          plugin,
          isManual: false,
          // Scan mode sends every add back to the add page, whether it submitted itself or
          // was finished by hand here; `instantAdd` is the search route saying this page was
          // reached by a scan that resolved to one exact item and needs no clicking, which
          // only its own one-time token can say.
          scanMode: res.locals.settings?.instantAdd === true || quick !== null,
          instantAdd: (res.locals.settings?.instantAdd === true && consumeInstantAddToken(req, plugin.id, req.query.instant)) || quick !== null,
          quickWish: quick === 'wishlist',
          listReturn: quick ? `${listReturn}${listReturn.includes('?') ? '&' : '?'}quick=1` : listReturn
        });
      } catch (err: any) {
        console.error(`Details fetch error for ${plugin.id} ID ${externalId}:`, err.message);
        res.render('add', {
          results: [],
          error: `${req.t('errors.api_error', { provider: source?.name || req.t(plugin.label) })} (${err.message})`,
          searchType: searchTypeHint || plugin.id,
          user: res.locals.user,
          currentType: `add-${plugin.id}`,
          sources: searchableSources(plugin, res.locals.settings),
          activeSource: source?.id || '',
          plugin
        });
      }
    });
  }

  // PLUGIN IMPORTERS (bulk imports: Discogs, Goodreads, CSV...). requireAdmin marks
  // bulk/destructive importers (e.g. CSV, RSS) as collection-admin-only, same tier as
  // the bulk tools in routes/adminRoutes.ts (delete-last-items, refresh-all).
  for (const importer of plugin.importers || []) {
    const middlewares = importer.requireAdmin
      ? [requireAuth, requireCollectionRole('admin')]
      : [requireAuth, requireCollectionRole('editor')];
    router.post(`/import/${importer.id}`, ...middlewares, trackImport, (req: any, res: any) => importer.handler(req, res));
  }

  /**
   * The item an id names, if it belongs to the active collection and to this plugin.
   *
   * The plugin behind a request comes from the URL prefix (`/album/...` is music), not
   * from the item the id points at, so without the kind an id could be handed to any
   * plugin's route and be answered by the wrong one. Scoped to the active collection so
   * a stale id (a form left open after switching collections) cannot reach another one.
   * What the collection hides from this member is not theirs to open, edit or move either.
   */
  const ownItem = (id: string, res: any): Filter => and(
    eq('_id', id),
    eq('collection', idOf(res.locals.activeCollectionId)),
    pluginKindFilter(plugin),
    visibleTo(res)
  );

  // Edit form of another item of the active collection, by its id, or '' when there is
  // no such item or no plugin left to edit it with.
  const nextEditPath = async (id: any, res: any): Promise<string> => {
    if (typeof id !== 'string' || !isId(id)) return '';
    const next = await db.items.findOne(and(
      eq('_id', id),
      eq('collection', idOf(res.locals.activeCollectionId)),
      visibleTo(res)
    ));
    // An item from before kinds existed belongs to the plugin that claims those.
    const nextPlugin = next
      ? registry.getAll().find(p => (next.kind ? p.kind === next.kind : p.matchesLegacyItems))
      : undefined;
    return next && nextPlugin ? `${nextPlugin.routePrefix}/edit/${next._id}` : '';
  };

  // Genres already used in the collection, offered by the item forms.
  const genresInUse = (res: any) => db.items.distinct('genre', and(
    eq('collection', idOf(res.locals.activeCollectionId)),
    visibleTo(res),
    ne('genre', ''),
    or(eq('kind', plugin.kind), missing('kind'))
  ));

  /**
   * Keeps out of a list whatever the person looking is not meant to see: what the
   * collection hides from its viewers, and what a share link's scope leaves out. Both,
   * because a list built by a plugin knows neither. Costs one query, and none at all on
   * an empty list.
   */
  const filterVisible = async (items: any[], res: any): Promise<any[]> => {
    if (!items || items.length === 0) return items || [];

    const query = and(
      isIn('_id', items.map((i: any) => idOf(i._id))),
      visibleTo(res),
      res.locals.isShareView ? shareScopeFilter(res.locals.shareScope) : null
    );

    const allowed = new Set(
      (await db.items.find(query, { fields: ['_id'] })).map((i: any) => String(i._id))
    );
    return items.filter((i: any) => allowed.has(String(i._id)));
  };

  /**
   * Guards a route a share link is allowed to reach (`allowShareView`). The handler is
   * the plugin's, so the core checks what it is about to be asked for rather than what
   * it hands back: the item named by `:id`, against the link's scope and the collection
   * it belongs to. A route without that parameter tells the core nothing it can check,
   * so a share visitor is turned away instead of trusted.
   *
   * Members go straight through; this costs a query to nobody but a share visitor.
   */
  const shareScopeGuard = async (req: any, res: any, next: any) => {
    if (!res.locals.isShareView) return next();

    const id = req.params.id;
    if (!isId(id)) {
      return res.status(404).send(req.t('errors.not_found'));
    }
    // Reached only by a share visitor, for whom the wishlist does not exist unless the
    // link opens it: the listing that would show it is closed to them, and its page has
    // to say the same.
    const item = await db.items.findOne(and(
      ownItem(id, res),
      wishlistHiddenFromViewer(res) ? eq('in_wishlist', false) : null
    ));
    if (!item || !await isWithinShareScope(res, item)) {
      return res.status(404).send(req.t('errors.not_found'));
    }
    next();
  };

  /**
   * Answers a plugin's route about an item (`:id`) hidden from this member as if there were
   * none. The plugin looks the item up itself, without knowing who is asking.
   */
  const hiddenItemGuard = async (req: any, res: any, next: any) => {
    const id = req.params.id;
    const visible = visibleTo(res);
    if (visible.op === 'all' || !isId(id)) return next();
    if (await db.items.exists(and(eq('_id', id), eq('collection', idOf(res.locals.activeCollectionId)), not(visible)))) {
      return res.status(404).json({ success: false, error: req.t('errors.not_found') });
    }
    next();
  };

  // PLUGIN API ROUTES (e.g. Discogs estimate for music)
  for (const apiRouteDef of plugin.apiRoutes || []) {
    const middlewares = apiRouteDef.requireAdmin
      ? [requireAuth, requireCollectionRole('admin')]
      : apiRouteDef.requireEditor
        ? [requireAuth, requireCollectionRole('editor')]
        : apiRouteDef.allowShareView
          ? [requireAuthOrShareView, shareScopeGuard]
          : [requireAuth];
    (router as any)[apiRouteDef.method](apiRouteDef.path, ...middlewares, hiddenItemGuard, (req: any, res: any) => apiRouteDef.handler(req, res));
  }

  // MANUAL ADD ENTRY
  if (plugin.getManualDefaults) {
    router.get(`/add-${plugin.id}/manual`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      try {
        const defaults = plugin.getManualDefaults!();
        const activeCollectionId = res.locals.activeCollectionId;

        // Handed over by the add page when a code found nothing there: the book is still in
        // someone's hand and its number is the one field on this form that cannot be looked
        // up, so it is filled in rather than read off the cover a second time. Ordinary form
        // input from here on, free to be corrected or cleared like anything else.
        if (typeof req.query.barcode === 'string' && req.query.barcode) {
          defaults.barcode = req.query.barcode;
        }
        // Same hand-over for a scanned barcode whose product name the source did not know:
        // the resolved name is shown on the add page, and this is where it would otherwise
        // have to be typed again.
        if (typeof req.query.title === 'string' && req.query.title.trim()) {
          defaults.title = req.query.title.trim();
        }

        const suggestions = await buildFieldSuggestions(plugin, activeCollectionId, visibleTo(res), defaults);
        const genres = await genresInUse(res);

        res.render('confirm', {
          item: defaults,
          user: res.locals.user,
          suggestions,
          genres,
          currentType: plugin.collectionType,
          existingItems: [],
          plugin,
          isManual: true,
          // Typed in by hand rather than scanned, so nothing submits itself here; what scan
          // mode still owes this form is landing back on the add page afterwards.
          scanMode: res.locals.settings?.instantAdd === true,
          instantAdd: false
        });
      } catch (err: any) {
        console.error(`Error loading manual add for ${plugin.id}:`, err.message);
        res.status(500).send(req.t('errors.generic_server_error'));
      }
    });
  }

  // SAVE HANDLER (Create / Update)
  router.post(`/save-${plugin.id}`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      const {
        mongo_id, title, year, cover_image, user_image,
        in_wishlist, comments, location, quantity,
        genres, styles, barcode, barcode_locked, added_at
      } = req.body;

      const adminId = req.user._id;
      const activeCollectionId = res.locals.activeCollectionId;
      const isWishlist = in_wishlist === 'true';
      // Where an add goes next when the form asks for somewhere other than the collection:
      // the add page it came from, in scan mode. Validated like any other path handed over
      // by a form, and left out of the wishlist and edit cases, which have their own
      // destination and did not come from a scan.
      const afterAdd = safeReturnPath(req.body.after_add, req.get('host'));
      // Scan mode from a console's list: a wish goes back to that list too, like an add,
      // and not to the wishlist. Only the confirm page opened from the list sends it.
      const wishReturn = safeReturnPath(req.body.wish_return, req.get('host'));
      const isBarcodeLocked = barcode_locked === 'on' || barcode_locked === 'true' || barcode_locked === true;

      const { genres: parsedGenres, styles: parsedStyles } = parseGenresAndStyles(genres, styles);

      // A cover left untouched posts back whatever the form displayed, i.e. the resolved
      // placeholder. Storing it would freeze a copy of the plugin's default image on the
      // item; kept empty instead, so the item follows that default if it ever changes.
      const placeholder = plugin.placeholderImage || DEFAULT_PLACEHOLDER_IMAGE;
      const submittedImages = imagesFromForm(req.body).filter(image =>
        image !== placeholder && image !== DEFAULT_PLACEHOLDER_IMAGE
      );
      const coverImage = submittedImages[0] || '';
      const secondaryImage = submittedImages[1] || '';

      // Build updateData generic object
      const updateData: any = {
        title,
        year,
        cover_image: coverImage,
        user_image: secondaryImage,
        images: submittedImages,
        in_wishlist: isWishlist,
        comments: comments || '',
        // Never the raw form value: the store is what turns it into the one spelling
        // the collection uses, and what creates the shelf when the picker invented one.
        location: await resolveShelfLocation(activeCollectionId, location),
        quantity: parseInt(quantity) || 1,
        genre: req.body.genre || (parsedGenres.length > 0 ? parsedGenres[0] : ''),
        genres: parsedGenres,
        styles: parsedStyles,
        barcode: barcode || '',
        barcode_locked: isBarcodeLocked,
        added_at: added_at ? new Date(added_at) : new Date(),
        kind: plugin.kind
      };

      // createItemRoutes() captures the shared plugin singleton at boot, so the fields
      // the per-collection decoration layer adds for the views are absent here. They
      // are read back from the active collection's settings, otherwise everything the
      // form posts for them would be silently dropped.
      const extraFields = toFieldDefinitions(getExtraFields(res.locals.settings, plugin.id));
      const extraValues: Record<string, any> = {};

      // Handle plugin specific fields
      for (const field of [...plugin.formFields, ...extraFields]) {
        if ([
          'title', 'year', 'cover_image', 'user_image', 'images', 'in_wishlist', 'comments',
          'location', 'quantity', 'barcode', 'barcode_locked', 'added_at', 'genres', 'styles', 'genre'
        ].includes(field.name)) {
          continue;
        }

        let value = req.body[field.name];

        if (field.name === EXTRA_FORMATS_FIELD) {
          // Posted as boxes, behind an empty value that says the form carried the field,
          // so ticking none clears it. A form without it leaves the stored list alone.
          value = value === undefined ? undefined
            : parseExtraFormats(value, plugin, req.body.format ?? req.body.media_type);
        } else if (field.type === 'custom' && req.body[`${field.name}_json`]) {
          // Custom editors (e.g. the tracklist editor) post their value as `<name>_json`
          value = JSON.parse(req.body[`${field.name}_json`]);
        } else if (field.type === 'rows') {
          // Posted the same way, and reduced to the declared columns. A form that does not
          // carry the field posts nothing, which leaves the stored rows alone.
          const posted = req.body[`${field.name}_json`];
          value = posted === undefined ? undefined : parseRows(posted, rowColumns(field));
        } else if (field.type === 'condition') {
          // Reduced to the parts this collection rates the type by, for the kind of item
          // the form says it is, and to the grades of the type's scale. A form that does not
          // carry it posts nothing, which leaves the stored condition alone.
          const posted = req.body[`${field.name}_json`];
          const parts = partsForKind(conditionPartsFor(res.locals.settings, plugin), kindOf(plugin, req.body));
          value = posted === undefined || parts.length === 0 ? undefined : cleanCondition(posted, parts, conditionScale(plugin));
        } else if (field.type === 'number') {
          value = value ? Number(value) : undefined;
        } else if (field.type === 'date') {
          // The date input posts YYYY-MM-DD, parsed as UTC midnight so the stored day
          // never shifts with the server timezone. An emptied input yields null rather
          // than undefined, so clearing the field actually unsets the stored value
          // instead of leaving the previous one in place.
          const raw = typeof value === 'string' ? value.trim() : value;
          const parsed = !raw ? null
            : new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : raw);
          value = parsed && !isNaN(parsed.getTime()) ? parsed : null;
        } else if (field.type === 'boolean') {
          value = value === 'on' || value === 'true' || value === true;
        } else if (field.type === 'tags' && typeof value === 'string') {
          // Tags inputs post a raw comma-separated string. Plugins with their own
          // schema path may split it in normalizeForSave(); extra fields, and any path
          // the plugin stores as a list of texts, are split here.
          if (field.extraField || (plugin.storedFields || {})[field.name]?.type === 'texts') {
            value = value.split(',').map((s: string) => s.trim()).filter(Boolean);
          }
        }

        if (value !== undefined) {
          if (field.extraField) {
            extraValues[field.name] = value;
          } else {
            updateData[field.name] = value;
          }
        }
      }

      if (Object.keys(extraValues).length > 0) {
        updateData.extra = extraValues;
      }

      // A price paid is an amount in a currency. A new one is taken in the currency of
      // whoever enters it; an edit keeps the one the amount already carries (below). An
      // amount that is not one (negative, a typo the browser let through) is dropped.
      if (updateData.purchase_price !== undefined) {
        const amount = Number(String(req.body.purchase_price).replace(',', '.'));
        if (Number.isFinite(amount) && amount >= 0) {
          updateData.purchase_price = Math.round(amount * 100) / 100;
          updateData.purchase_currency = res.locals.user?.currency || 'USD';
        } else {
          delete updateData.purchase_price;
        }
      }

      // Plugin schema fields without a form field (external ids like discogs_id,
      // tmdb_id, igdb_id, hardcover_slug...) are posted as hidden inputs
      for (const [key, field] of Object.entries(plugin.storedFields || {})) {
        if (field.systemOnly) continue;
        // Read above from their own `_json` input, which checks them: never as posted.
        if (plugin.formFields.some(f => f.name === key && (f.type === 'rows' || f.type === 'condition'))) continue;
        if (updateData[key] === undefined && req.body[key] !== undefined && req.body[key] !== '') {
          updateData[key] = req.body[key];
        }
      }

      // An id the field cannot hold as typed (an IMDB "tt..." in a field of TMDB numbers)
      // is turned into the plugin's own by the plugin when it knows how. One nothing
      // matches is said plainly, instead of failing the save on the field's type.
      const idField = plugin.externalIdField;
      const typedId = idField && typeof updateData[idField] === 'string' ? updateData[idField].trim() : '';
      if (idField && typedId && plugin.storedFields?.[idField]?.type === 'number' && !/^\d+$/.test(typedId)) {
        let patch: Record<string, any> | null = null;
        if (typeof plugin.resolveExternalId === 'function') {
          try {
            patch = await plugin.resolveExternalId(typedId, { language: metadataLanguage(req) });
          } catch (err: any) {
            // The lookup never ran: saying no entry matches would send the owner hunting
            // for a better id when theirs may be right.
            console.error(`[ERR] Resolving the id typed for ${plugin.id}:`, err?.message || err);
            return res.status(502).send(req.t('errors.external_id_lookup_failed', { id: typedId }));
          }
        }
        if (!patch) return res.status(400).send(req.t('errors.external_id_not_found', { id: typedId }));
        Object.assign(updateData, patch);
      }

      // Which database this save came from. Not a plugin schema path (every item carries
      // the pair, whatever its plugin), so the loop above does not pick it up. Taken only
      // when the form actually posts it: a manual add posts neither, and must not blank
      // the reference an earlier lookup wrote.
      if (req.body.source && req.body.source_id) {
        updateData.source = String(req.body.source);
        updateData.source_id = String(req.body.source_id);
      }

      // Optional per-plugin normalization (e.g. books mirror barcode <-> isbn)
      if (typeof plugin.normalizeForSave === 'function') {
        plugin.normalizeForSave(updateData);
      }

      // Asked before the duplicate lookup below, which assumes one submission is one
      // document: a show being added with its seasons has to decide for itself what is
      // already there and what attaches to what.
      if (!mongo_id && typeof plugin.handleCreate === 'function') {
        const handled = await plugin.handleCreate(updateData, {
          body: req.body,
          ownerId: adminId,
          collectionId: activeCollectionId,
          visible: visibleTo(res),
          language: metadataLanguage(req)
        });
        if (handled) {
          try {
            await deleteUnusedManagedItemImages(submittedImages);
          } catch (cleanupError) {
            console.warn('[ITEM IMAGE] Post-create cleanup failed:', cleanupError);
          }
          if (isWishlist) {
            void noticeWish({ collection: res.locals.activeCollection, actor: req.user, item: { title: updateData.title, cover_image: updateData.cover_image }, itemPath: plugin.routePrefix });
            return res.redirect(wishReturn ? withAddedNotice(wishReturn, updateData.title, null, true) : '/wishlist');
          }
          return res.redirect(afterAdd
            ? withAddedNotice(afterAdd, updateData.title, null)
            : `/collection?type=${plugin.collectionType}`);
        }
      }

      let existingItem: any;
      let isEdit = false;
      // Set only when this add landed on an item that was already there, whose quantity it
      // bumped: the number the add page reports back.
      let mergedQuantity: number | null = null;

      if (mongo_id) {
        // Scope the edit to the active collection so a stale mongo_id (e.g. from a
        // form left open after switching collections) can't target another item. A
        // miss here must fail outright, not fall through to the duplicate-match
        // branch below and silently overwrite an unrelated item.
        existingItem = isId(mongo_id) ? await db.items.findOne(ownItem(mongo_id, res), { defaults: true }) : null;
        if (!existingItem) {
          return res.status(404).send(req.t('errors.not_found'));
        }
        isEdit = true;
      } else if (res.locals.settings?.mergeDuplicates !== false) {
        // Opt-out per collection: with the merge disabled every add gets its own entry
        // instead of bumping the matching item's quantity. Settings documents predating
        // the option have no value at all, so only an explicit false turns it off.
        // The plugin's own lookup answers "do I already own this?". A wish is matched
        // against the wishlist instead: a copy already owned does not cancel it (another
        // edition, a gift), and a wish already listed is not listed twice.
        existingItem = isWishlist
          ? await findWishlistDuplicate(plugin, activeCollectionId, req.body)
          : await plugin.findDuplicate(activeCollectionId, req.body);
        // Two copies in different conditions are two things on the shelf: one more of the
        // same only when it is in the same state, an add rated nothing on one rated nothing.
        if (existingItem && !isWishlist) {
          const parts = partsForKind(conditionPartsFor(res.locals.settings, plugin), kindOf(plugin, req.body));
          existingItem = await copyInSameState(plugin, existingItem, copy => sameCondition(copy.condition, updateData.condition, parts));
        }
        // A copy hidden from this member is not theirs to add to: theirs is a new entry.
        if (existingItem) [existingItem] = await filterVisible([existingItem], res);
      }

      let savedItemId: any = existingItem?._id;
      if (existingItem) {
        const qtyToAdd = parseInt(quantity) || 1;
        // Wanting a title twice is still one wish: only owned copies add up.
        const finalQty = isEdit ? qtyToAdd
          : isWishlist ? (existingItem.quantity || 1)
          : (existingItem.quantity || 1) + qtyToAdd;
        if (!isEdit) mergedQuantity = finalQty;

        let saveObj: any;
        const unsetObj: Record<string, ''> = {};
        if (isEdit) {
          saveObj = { ...updateData, quantity: finalQty };
          // Do not reset the added date when editing an existing item
          if (!added_at) {
            saveObj.added_at = existingItem.added_at || new Date();
          }

          // An emptied input now clears the stored value instead of being ignored, which
          // is the only way to detach a wrong external id (a CSV import matching the
          // wrong Discogs release) or to blank a number field. Written as a removal rather
          // than as the empty string it is posted as, which a number field would reject.
          //
          // Eligible: a path the form posted back blank, and that nothing above already
          // resolved. A key absent from the body means the form does not carry that path
          // at all, not that the owner emptied it, so it stays untouched: tracklist comes
          // back as `tracklist_json`, episodes never come back, and unsetting either
          // would wipe the ratings and notes the owner attached to them.
          for (const fieldName of Object.keys(plugin.storedFields || {})) {
            const postedValue = req.body[fieldName];
            const isBlank = typeof postedValue === 'string' && postedValue.trim() === '';
            const alreadyResolved = saveObj[fieldName] !== undefined;
            const storedValue = existingItem[fieldName];
            const hasStoredValue = storedValue !== undefined && storedValue !== null && storedValue !== '';
            if (isBlank && !alreadyResolved && hasStoredValue) {
              unsetObj[fieldName] = '';
              delete saveObj[fieldName];
            }
          }

          // The price paid follows the same rule, as a base path the loop above does not
          // see, and takes its currency along when emptied. Kept in the currency it was
          // entered in: the edit form showed the amount in that one, whoever edits it now.
          if (typeof req.body.purchase_price === 'string') {
            if (saveObj.purchase_price === undefined) {
              if (existingItem.purchase_price !== undefined && existingItem.purchase_price !== null) unsetObj.purchase_price = '';
              if (existingItem.purchase_currency) unsetObj.purchase_currency = '';
              delete saveObj.purchase_currency;
            } else if (existingItem.purchase_currency) {
              saveObj.purchase_currency = existingItem.purchase_currency;
            }
          }

          // Detaching the external id detaches the record it pointed at. refreshPatchFor()
          // prefers the stored source pair over the plugin's own id field, so leaving the
          // pair behind would keep refreshing the item from the very match its owner just
          // rejected, which is what emptying the id is for. Typing a different id in is the
          // same rejection: the pair would still name the old record and win over the new
          // one, while without it the refresh falls back to the id field the owner just
          // set. Skipped when the form posts a pair of its own, which is a re-attachment
          // rather than a detachment.
          const detachedIdField = plugin.externalIdField;
          const storedId = detachedIdField ? existingItem[detachedIdField] : undefined;
          const postedId = detachedIdField ? saveObj[detachedIdField] : undefined;
          const idReplaced = postedId !== undefined && postedId !== null && String(postedId).trim() !== ''
            && storedId !== undefined && storedId !== null && String(storedId).trim() !== ''
            && String(postedId).trim() !== String(storedId).trim();
          if (detachedIdField && (unsetObj[detachedIdField] !== undefined || idReplaced) && !saveObj.source_id) {
            if (existingItem.source) unsetObj.source = '';
            if (existingItem.source_id) unsetObj.source_id = '';
            delete saveObj.source;
            delete saveObj.source_id;
          }
        } else {
          // Duplicate: increment quantity and backfill identifiers/metadata the existing record
          // still lacks: the external id, the barcode, plus any plugin-declared backfillFields
          // (e.g. books' isbn). This enriches a manually-added item once matched via search.
          saveObj = { quantity: finalQty };
          const idField = plugin.externalIdField;
          const backfillKeys = new Set<string>(['barcode', ...(plugin.backfillFields || [])]);
          if (idField) backfillKeys.add(idField);
          for (const key of backfillKeys) {
            const incoming = updateData[key];
            const existingEmpty = existingItem[key] === undefined || existingItem[key] === null || existingItem[key] === '';
            if (incoming !== undefined && incoming !== null && incoming !== '' && existingEmpty) {
              saveObj[key] = (key === idField && /^\d+$/.test(String(incoming))) ? parseInt(String(incoming)) : incoming;
            }
          }

          // The source pair is backfilled as one value: half of it says nothing, and a
          // stored id belongs to whichever database handed it out. Left alone as soon as
          // the existing item already names a source, even a different one, since that is
          // where its metadata came from and where a refresh has to go looking.
          if (updateData.source && updateData.source_id && !existingItem.source) {
            saveObj.source = updateData.source;
            saveObj.source_id = updateData.source_id;
          }
        }

        // Address the extra values one key at a time: writing `extra` as a whole would
        // replace the bag and drop the values of any field this form did not
        // carry (one removed from the settings, or declared in another collection).
        if (saveObj.extra && typeof saveObj.extra === 'object') {
          for (const [key, value] of Object.entries(saveObj.extra)) {
            saveObj[`extra.${key}`] = value;
          }
          delete saveObj.extra;
        }

        // Written as this plugin's type. The form posts every value as a string, and an
        // item of no type knows nothing of `tmdb_id` or `discogs_id`, so they were once
        // written raw: one edit was enough to turn a numeric external id into "1396",
        // which then matched nothing that looked it up as a number. The collection's own
        // `extra.*` fields still go through, undeclared as they are.
        await db.items.updateOne(
          eq('_id', idOf(existingItem._id)),
          { set: { ...saveObj, ...editStamp(adminId) }, unset: Object.keys(unsetObj) },
          { kind: plugin.kind, allowUndeclared: true }
        );

        // What the owner rewrote in the edit form outlives the next refresh, and what they
        // hand back goes to the source again (core/keptFields.ts). Read off the stored
        // item before and after, once every value has been cast, so a value that only
        // made the round trip through the form is not taken for a change.
        if (isEdit) {
          const after = await db.items.findOne(eq('_id', idOf(existingItem._id)), { defaults: true });
          const posted = req.body.revert_fields;
          const reverted = (Array.isArray(posted) ? posted : [posted]).filter((f: any) => typeof f === 'string' && f);
          const tracked = after && trackOwnerEdits(existingItem, after, reverted, [plugin.externalIdField].filter(Boolean) as string[]);
          if (tracked) {
            await db.items.updateOne(eq('_id', idOf(existingItem._id)), tracked, { kind: plugin.kind, allowUndeclared: true });
          }
        }
      } else {
        const created = await db.items.create({
          ...updateData,
          owner: adminId,
          collection: activeCollectionId
        });
        if (isWishlist) {
          void noticeWish({ collection: res.locals.activeCollection, actor: req.user, item: created, itemPath: plugin.routePrefix });
        }
        savedItemId = created?._id;
      }
      // A copy of the images it links to, when the collection keeps them (#136).
      copyItemImagesSoon(savedItemId, activeCollectionId);

      try {
        await deleteUnusedManagedItemImages([
          ...submittedImages,
          ...(existingItem ? imagesForItem(existingItem) : [])
        ]);
      } catch (cleanupError) {
        console.warn('[ITEM IMAGE] Post-save cleanup failed:', cleanupError);
      }

      // An edit lands back on the item, where the change can be seen; the page it was
      // started from travels along, so the item's own back arrow still returns there with
      // its filters and page number. Adding is different and keeps going to the list,
      // which is where someone looks for what they just added.
      const returnTo = safeReturnPath(req.body.return_to, req.get('host'));
      if (isEdit && existingItem) {
        const origin = returnTo ? `?from=${encodeURIComponent(returnTo)}` : '';
        // "Save and next": on to the edit form of the item after this one in the list it
        // was opened from, whatever its type. Only an item of the same collection.
        const nextPath = await nextEditPath(req.body.next_id, res);
        res.redirect(`${nextPath || `${plugin.routePrefix}/${existingItem._id}`}${origin}`);
      } else if (isWishlist) {
        res.redirect(wishReturn ? withAddedNotice(wishReturn, updateData.title, null, true) : '/wishlist');
      } else if (afterAdd) {
        // Scan mode: back to the add page, which is where the next item is going in, with
        // what just landed named in the query string since this page shows no list.
        res.redirect(withAddedNotice(afterAdd, updateData.title, mergedQuantity));
      } else {
        res.redirect(`/collection?type=${plugin.collectionType}`);
      }
    } catch (err: any) {
      if (err instanceof ItemImageValidationError) {
        const key = err.code === 'too_many' ? 'image_manager.too_many' : 'image_manager.too_large';
        return res.status(400).send(req.t(key, {
          max: MAX_ITEM_IMAGES,
          maxMb: Math.floor(MAX_ITEM_IMAGE_BYTES / (1024 * 1024))
        }));
      }
      if (err?.name === 'CastError' && typeof err.path === 'string') {
        // A value of the wrong type in a field the form does not show by label (a hand-typed
        // id): named all the same, rather than failing as a server error.
        const field = plugin.formFields.find(f => f.name === err.path);
        const label = field ? req.t(field.label) : err.path === plugin.externalIdField ? req.t('common.external_id_label') : err.path;
        return res.status(400).send(req.t('errors.invalid_fields', { fields: label }));
      }
      if (isValidationError(err)) {
        // A required field left empty or a value of the wrong type: named for the person
        // who filled the form, by the label it shows them.
        const shown = [...plugin.formFields, ...toFieldDefinitions(getExtraFields(res.locals.settings, plugin.id))];
        const fields = Object.keys(validationMessages(err)).map(name => {
          const field = shown.find(f => f.name === name);
          return field ? req.t(field.label) : name;
        });
        return res.status(400).send(req.t('errors.invalid_fields', { fields: fields.join(', ') }));
      }
      console.error(`Save error for ${plugin.id}:`, err);
      res.status(500).send(req.t('errors.generic_server_error'));
    }
  });

  // STANDARD CRUD ROUTE ACTIONS
  // GET /{prefix}/edit/:id -> edit form
  router.get(`${plugin.routePrefix}/edit/:id`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      if (!isId(req.params.id)) {
        return res.status(404).send(req.t('errors.not_found'));
      }
      const activeCollectionId = res.locals.activeCollectionId;
      const item = await db.items.findOne(ownItem(req.params.id, res), { defaults: true });
      if (!item) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      const suggestions = await buildFieldSuggestions(plugin, activeCollectionId, visibleTo(res), item);
      const genres = await genresInUse(res);

      // The source a refresh asks, named on the offer to take its values back.
      const refreshSource = sourceForItem(plugin, item) || legacySource(plugin);

      res.render('edit', {
        item: plugin.formatForView(item),
        plugin,
        canRefreshItem: canRefresh(plugin),
        offeredSourceValues: offeredSourceValues(item),
        refreshSourceName: refreshSource?.name || '',
        suggestions,
        genres,
        // Handed over by the item page and posted back with the form: the Referer here is
        // the item page, which is not where anyone wants to land after saving.
        backUrl: safeReturnPath(req.query.from, req.get('host')),
        user: res.locals.user
      });
    } catch (err: any) {
      console.error(`Edit form error for ${plugin.id}:`, err.message);
      res.status(500).send(req.t('errors.generic_server_error'));
    }
  });

  // COPY TO A NEW ENTRY (e.g. the same work in a second format)
  // Renders the confirm/manual form pre-filled from an existing item, minus what belongs
  // to that one copy (see buildCopySeed), so it saves as a brand-new document through the
  // create path. Generic across every plugin. No format is preselected: the duplicate
  // banner lights up on its own from the fields that tell two copies apart, until the
  // user changes one.
  router.get(`${plugin.routePrefix}/copy/:id`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      if (!isId(req.params.id)) {
        return res.status(404).send(req.t('errors.not_found'));
      }
      const activeCollectionId = res.locals.activeCollectionId;

      const source = await db.items.findOne(ownItem(req.params.id, res), { defaults: true });
      // Same rule as the button on the detail page: a wishlist entry is not owned yet, and
      // a season or a show holding seasons is added through its own flow. Copying a season
      // would also leave a season number on an item attached to no show.
      const isNested = (source?.season !== undefined && source?.season !== null) || !!source?.parent;
      if (!source || source.in_wishlist || isNested || await db.items.exists(eq('parent', idOf(source._id)))) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      const formatted = plugin.formatForView(source);
      // getVariants leaves the source out, so a single copy would come back empty and the
      // banner would stay dark on load although the form starts on the source's format.
      const variants = await filterVisible(await plugin.getVariants(formatted), res);
      const existingItems = [{ ...formatted }, ...variants.map(v => plugin.formatForView(v))];
      const seed: any = buildCopySeed(formatted, plugin);

      const suggestions = await buildFieldSuggestions(plugin, activeCollectionId, visibleTo(res), seed);
      const genres = await genresInUse(res);

      res.render('confirm', {
        item: seed,
        user: res.locals.user,
        suggestions,
        genres,
        currentType: plugin.collectionType,
        existingItems,
        plugin,
        isManual: true,
        // Started from the item, not from a search: leaving the form goes back there.
        backHref: `${plugin.routePrefix}/${source._id}`
      });
    } catch (err: any) {
      console.error(`Error loading copy form for ${plugin.id}:`, err.message);
      res.status(500).send(req.t('errors.generic_server_error'));
    }
  });

  // GET /{prefix}/:id -> details view
  router.get(`${plugin.routePrefix}/:id`, requireAuthOrShareView, async (req: any, res: any) => {
    try {
      if (!isId(req.params.id)) {
        return res.status(404).send(req.t('errors.not_found'));
      }
      // An item the collection hides from its viewers is hidden from its page too, not just
      // from the grid: the id is the only thing standing between the two, and a share link
      // hands it to whoever wants to try one.
      const visible = visibleTo(res);
      const item = await db.items.findOne(and(
        ownItem(req.params.id, res),
        // What someone merely wants is not part of what a public link was opened to show,
        // unless the link opens the wishlist, and every listing a share visitor can reach
        // already says so.
        wishlistHiddenFromViewer(res) ? eq('in_wishlist', false) : null
      ), { defaults: true });
      if (!item) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      // A scoped share link must not leak an out-of-scope item by URL-guessing its id,
      // even though the collection listing itself already excludes it from the query.
      if (!await isWithinShareScope(res, item)) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      // A share link sees the item without what stays between members (core/cardFields.ts).
      const forViewer = (record: any) => res.locals.isShareView ? forShareView(plugin.formatForView(record)) : plugin.formatForView(record);
      const formatted = forViewer(item);

      // A plugin looks its other editions up by what they are (same title and artist, same
      // set number), which it can do without knowing who is asking. Whether one of them is
      // hidden is the collection's business, not the plugin's, so it is settled here rather
      // than by handing every plugin a viewer to reason about.
      const variants = await filterVisible(await plugin.getVariants(formatted), res);

      // What this item holds, if anything: the seasons of a show. Kept out of every
      // listing, so this page is the only way to them, which is also why deleting the
      // holder takes them along.
      const contained = await db.items.find(and(eq('parent', idOf(item._id)), visible));

      // The box this item is kept in and what it keeps itself (core/insideItems.ts), of
      // whatever type, each with its own page. Through a scoped share link, only those the
      // link covers: a box may hold items of a type it does not.
      const linked = res.locals.isShareView ? and(visible, shareScopeFilter(res.locals.shareScope)) : visible;
      const insideBox: any = item.inside
        ? await db.items.findOne(and(eq('_id', idOf(item.inside)), linked), { fields: ['title', 'kind'] })
        : null;
      const boxContents = await contentsOf(item._id, linked);
      const asLink = (entry: any) => {
        const kindPlugin = registry.getByKind(entry.kind);
        const href = itemHref(entry);
        if (!kindPlugin || !href) return null;
        const shown = kindPlugin.formatForView(entry);
        return {
          _id: String(entry._id),
          title: entry.title || '',
          creator: shown?.[kindPlugin.creatorField] || '',
          year: entry.year || '',
          image: Array.isArray(entry.images) && entry.images[0] ? entry.images[0] : null,
          cover: entry.cover_image || '',
          type: req.t(kindPlugin.label, { defaultValue: kindPlugin.label }),
          href
        };
      };

      // Where this page was opened from, so leaving it, editing or deleting comes back to
      // the very page someone was on rather than the first one. The explicit parameter
      // wins: after saving an edit the header points at the form, while the parameter
      // still carries the listing that started the whole thing.
      //
      // A Referer that is another page of this plugin's items (a season, a variant, the
      // show a season belongs to, its episodes) is not a listing, and trusting it made two
      // such pages send "back" to each other with no way out. It is dropped, and the view
      // falls back to the collection itself. safeReturnPath keeps BASE_URL on what it
      // returns, hence the prefix in the pattern.
      //
      // The id may be preceded by an item sub-route (edit/, copy/) and followed by one
      // (e.g. /label): those pages are item pages too, so coming back from the Copy or
      // Edit form must not treat the form's URL as a listing (that looped detail <-> copy).
      const refererPath = safeReturnPath(req.get('Referer'), req.get('host'));
      const backUrl = safeReturnPath(req.query.from, req.get('host'))
        || (isItemSubPage(refererPath, plugin.routePrefix) ? '' : refererPath);

      // The items around this one in that listing, to step through it without going back.
      // Not for a contained item, which no listing shows.
      const neighbors = backUrl && !item.parent ? await listingNeighbors(req, res, backUrl, String(item._id)) : null;

      // And what holds this one, if anything: a season is absent from every listing, so
      // "back to the collection" would send its page nowhere useful. The show it belongs
      // to is the place to go back to.
      const holder: any = item.parent
        ? await db.items.findOne(and(eq('_id', idOf(item.parent)), visible), { fields: ['title'] })
        : null;

      // Who put the item there and who last touched it, for the people who share the
      // collection. A public link says nothing about them: it was opened to show a shelf,
      // not to name the household behind it, so the lookups do not even run.
      const toProfile = (u: any) => u ? { username: u.username, img: u.img || '/ressources/no-pp.jpg' } : null;
      const [addedBy, modifiedBy] = res.locals.isShareView ? [null, null] : await Promise.all([
        item.owner ? db.users.findById(idOf(item.owner), { fields: ['username', 'img'] }) : null,
        item.modified_by ? db.users.findById(idOf(item.modified_by), { fields: ['username', 'img'] }) : null
      ]);

      res.render('detail', {
        // Text fields and notes show their links clickable (core/markdown.ts renderLinks).
        linkify: renderLinks,
        escapeHtml,
        item: formatted,
        requestCard: await requestCardData(res, item, req.t.bind(req)),
        requestMsg: req.query.request_msg,
        requestField: req.query.request_field,
        plugin,
        variants: variants.map(forViewer),
        addedBy: toProfile(addedBy),
        modifiedBy: toProfile(modifiedBy),
        contains: contained.map(c => plugin.formatForView(c)),
        holder: holder ? { _id: holder._id, title: holder.title } : null,
        insideBox: insideBox ? asLink(insideBox) : null,
        boxContents: boxContents.map(asLink).filter(Boolean),
        backUrl,
        neighbors,
        // Not for an item held by another (a season): it stands for its holder's release.
        canAnyEdition: !item.parent && namesEdition(plugin, item),
        containsLabel: plugin.cardContains ? plugin.cardContains(item, contained) : null,
        user: res.locals.user
      });
    } catch (err: any) {
      console.error(`Detail page error for ${plugin.id}:`, err.message);
      res.status(500).send(req.t('errors.generic_server_error'));
    }
  });

  // GET /{prefix}/:id/label -> printable label, either a QR code linking back to the
  // item's detail page or a barcode of its stored barcode value. ?type=barcode picks
  // the barcode; anything else (including a missing/unavailable barcode) falls back
  // to QR, so the two never render on the same label at once.
  router.get(`${plugin.routePrefix}/:id/label`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      if (!isId(req.params.id)) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      const item = await db.items.findOne(ownItem(req.params.id, res), { defaults: true });
      if (!item) {
        return res.status(404).send(req.t('errors.not_found'));
      }

      let codeType: 'qr' | 'barcode' = 'qr';
      let codeDataUrl: string | null = null;
      // Trimmed: a field holding only spaces encodes into a valid but meaningless
      // symbol, and must not offer the barcode choice either.
      const barcodeValue = (item.barcode || '').trim();

      if (req.query.type === 'barcode' && barcodeValue) {
        codeDataUrl = await generateBarcodeDataUrl(barcodeValue);
        if (codeDataUrl) codeType = 'barcode';
      }

      if (!codeDataUrl) {
        const url = `${getPublicProtocol(req)}://${req.get('host')}${BASE_URL}${plugin.routePrefix}/${item._id}`;
        codeDataUrl = await QRCode.toDataURL(url, { width: 320, margin: 1 });
        codeType = 'qr';
      }

      // ?format=json: the code alone, for the phone item page's label sheet, which
      // previews it in place rather than opening this page.
      if (req.query.format === 'json') {
        return res.json({ codeType, codeDataUrl, hasBarcode: !!barcodeValue });
      }

      res.render('label', {
        item: plugin.formatForView(item),
        plugin,
        codeType,
        codeDataUrl,
        hasBarcode: !!barcodeValue,
        // ?print=1: opened by a Print button, so the print dialog comes up on its own.
        autoPrint: req.query.print === '1',
        user: res.locals.user
      });
    } catch (err: any) {
      console.error(`Label error for ${plugin.id}:`, err.message);
      res.status(500).send(req.t('errors.generic_server_error'));
    }
  });

  // DELETE /api/{prefix}/:id -> delete item
  router.delete(`/api${plugin.routePrefix}/:id`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      const item = isId(req.params.id) ? await db.items.findOne(ownItem(req.params.id, res), { fields: ['_id'] }) : null;
      if (!item) {
        return res.status(404).json({ success: false, error: req.t('errors.not_found') });
      }
      // Takes the seasons of a show with it: they are only reachable from here.
      const deleted = await deleteItemsAndContents([item._id]);
      res.json({ success: true, deleted });
    } catch (err: any) {
      console.error(`Delete error for ${plugin.id}:`, err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/{prefix}/:id/refresh-info -> refresh metadata of single item
  if (canRefresh(plugin)) {
    router.post(`/api${plugin.routePrefix}/:id/refresh-info`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
      try {
        const item = isId(req.params.id) ? await db.items.findOne(ownItem(req.params.id, res), { defaults: true }) : null;
        if (!item) {
          return res.status(404).json({ success: false, error: "Item not found" });
        }
        // Said plainly rather than failing: an item typed in by hand has nothing to be
        // refreshed from until its id is filled in.
        if (!isLinkedToSource(plugin, item)) {
          return res.status(422).json({
            success: false,
            error: req.t('detail.refresh_no_source', { field: req.t(plugin.externalIdLabel || 'common.external_id_label') })
          });
        }

        // Through the item's own source where the plugin can merge one, so an item that
        // came from somewhere other than the plugin's historical provider refreshes
        // against the database that actually holds it.
        const result = await refreshPatchFor(plugin, item, req);
        // Persist the refreshed metadata (some plugins already persist internally; this is
        // idempotent). Written as this plugin's type, or fields only it stores, like a
        // tracklist, would be dropped.
        // Stamped even when the provider returned nothing new: the question the date
        // answers is when the metadata was last checked, not when it last changed.
        const update = { ...(result || {}) };
        const replacedCover = alignImagesAfterRefresh(item, update);
        await db.items.updateOne(eq('_id', idOf(item._id)), { set: { ...update, ...syncStamp() } }, { kind: plugin.kind });
        copyItemImagesSoon(item._id, item.collection);
        if (replacedCover) {
          try {
            await deleteUnusedManagedItemImages([replacedCover]);
          } catch (cleanupError) {
            console.warn('[ITEM IMAGE] Post-refresh cleanup failed:', cleanupError);
          }
        }
        res.json({ success: true, ...result });
      } catch (err: any) {
        console.error(`Refresh item error for ${plugin.id}:`, err.message);
        res.status(500).json({ success: false, error: err.message });
      }
    });
  }

  // POST /api/{prefix}/:id/move-to-collection -> move from wishlist to collection
  router.post(`/api${plugin.routePrefix}/:id/move-to-collection`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      const stamp = editStamp(req.user._id);
      const moved = isId(req.params.id)
        && (await db.items.updateOne(ownItem(req.params.id, res), { set: { in_wishlist: false, added_at: new Date(), ...stamp } })).matched > 0;
      // A miss means the id is not this plugin's to move (or not in this collection).
      // Saying "success" there would tell the page a move happened that never did.
      if (!moved) {
        return res.status(404).json({ success: false, error: req.t('errors.not_found') });
      }
      await moveContentsToWishlist(req.params.id, false, stamp);
      res.json({ success: true });
    } catch (err: any) {
      console.error(`Move to collection error for ${plugin.id}:`, err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/{prefix}/:id/move-to-wishlist -> send an owned item back to the wishlist
  // (sold, broken, added by mistake). Mirror of the route above, added_at included: both
  // lists sort on it, so the item lands where the move just happened rather than buried
  // at its old acquisition date.
  router.post(`/api${plugin.routePrefix}/:id/move-to-wishlist`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      const stamp = editStamp(req.user._id);
      const moved = isId(req.params.id)
        && (await db.items.updateOne(ownItem(req.params.id, res), { set: { in_wishlist: true, added_at: new Date(), ...stamp } })).matched > 0;
      // A miss means the id is not this plugin's to move (or not in this collection).
      // Saying "success" there would tell the page a move happened that never did.
      if (!moved) {
        return res.status(404).json({ success: false, error: req.t('errors.not_found') });
      }
      await moveContentsToWishlist(req.params.id, true, stamp);
      res.json({ success: true });
    } catch (err: any) {
      console.error(`Move to wishlist error for ${plugin.id}:`, err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/{prefix}/:id/any-edition -> the item stops naming one release and stands
  // for any edition of its work (core/anyEdition.ts). Owned or wished for alike.
  router.post(`/api${plugin.routePrefix}/:id/any-edition`, requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
    try {
      const filter = isId(req.params.id) ? ownItem(req.params.id, res) : null;
      const item = filter ? await db.items.findOne(filter, { defaults: true }) : null;
      // An item held by another (a season) stands for its holder's release, as on the page.
      if (!item || item.parent) return res.status(404).json({ success: false, error: req.t('errors.not_found') });
      const patch = anyEditionPatch(plugin, item);
      if (patch) {
        await db.items.updateOne(filter!, { set: { ...patch.set, ...editStamp(req.user._id) }, unset: patch.unset }, { kind: plugin.kind, allowUndeclared: true });
      }
      res.json({ success: true, changed: !!patch });
    } catch (err: any) {
      console.error(`Any edition error for ${plugin.id}:`, err.message);
      res.status(500).json({ success: false, error: req.t('errors.generic_server_error') });
    }
  });

  return router;
}
