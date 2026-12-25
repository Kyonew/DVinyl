import { PluginDefinition, SearchResult } from './types';
import { resolveSource, SearchableSource } from './sources';
import { parseCsvRecords, syncStamp } from './helpers';
import { db } from './db';
import { and, ci, eq, idOf } from './db/query';
import { createShelfLocationResolver } from './shelfStore';
import { findWishlistDuplicate } from './wishlistDuplicate';
import { editionIdOf } from './editionId';
import { metadataLanguage } from './metadataLanguage';
import { allowsExtraFormats, parseExtraFormats } from './extraFormats';
import { conditionPartsFor, kindOf, partsForKind, sameCondition } from './copyCondition';
import { copyInSameState } from './sameStateCopy';

/**
 * Generic engine behind the CSV importers declared by plugins (Libib & co.).
 *
 * The core stays agnostic: it owns the plumbing every CSV import repeats (parse,
 * row filtering, duplicate check, socket progress, optional enrichment through the
 * plugin's own search provider), while the plugin only says how one row becomes one
 * item of its own kind.
 */

export type CsvRow = Record<string, string>;

export interface CsvImportContext {
  userId: any;
  collectionId: any;
  isWishlist: boolean;
  /** Raw POST body, so a mapper can read its own extra fields (default format...). */
  body: any;
  req: any;
}

export interface CsvImportSpec {
  plugin: PluginDefinition;

  /** Keeps only the rows this importer targets (e.g. Libib's item_type === 'book'). */
  accepts?(row: CsvRow, ctx: CsvImportContext): boolean;

  /** Turns an accepted row into a save payload. Return null to skip the row. */
  mapRow(row: CsvRow, ctx: CsvImportContext): Promise<Record<string, any> | null> | Record<string, any> | null;

  /** Columns the file must expose, else the whole import is rejected upfront. */
  requiredColumns?: string[];

  /**
   * Records to import, when the caller already has them. The AI import builds its rows
   * from a model's reply rather than from a file, and everything after the parse - the
   * mapping, the duplicate check, the enrichment, the progress events - is identical.
   * When absent, the CSV in the request body is parsed as before.
   */
  rows?: CsvRow[];

  /** Separator of the file. Plugin importers know theirs; the generic one is told. */
  delimiter?: string;

  /**
   * Query sent to the plugin's search provider when enrichment is on. Returning an
   * empty string skips enrichment for that item. Defaults to the item title.
   */
  searchQuery?(row: CsvRow, data: Record<string, any>): string;

  /**
   * Extra options passed to the search provider (e.g. music needs `type` to search
   * the right support on Discogs, else every lookup is filtered to vinyl).
   */
  searchOptions?(row: CsvRow, data: Record<string, any>): Record<string, any>;

  /** Anti rate-limit delay between two enriched items (ms). */
  enrichDelayMs?: number;
}

/** Base Item paths an enrichment result may fill, on top of the plugin's own schema. */
// `source`/`source_id` among them: a row identified by a lookup owes its metadata to
// that database, and an item that cannot say so can no longer be traced back to it.
const ENRICHABLE_BASE_FIELDS = ['cover_image', 'year', 'barcode', 'genre', 'genres', 'styles', 'source', 'source_id'];

/** Giving up on one provider lookup rather than stalling the whole import on it. */
const ENRICH_TIMEOUT_MS = 20000;

const isEmptyValue = (value: any): boolean =>
  value === undefined || value === null || value === '' || value === 0 ||
  (Array.isArray(value) && value.length === 0);

/**
 * Paths an enrichment result is allowed to write on this plugin's items.
 *
 * The fields the plugin uses to tell two copies apart (variant, zone, region, format...)
 * are excluded: the CSV and the import form are what decide those. Letting a provider
 * fill one, for instance the variant of the first Discogs hit, would make the next run
 * of the same file see a different item and import everything a second time.
 */
function enrichableFields(plugin: PluginDefinition): Set<string> {
  const fields = new Set([
    ...Object.entries(plugin.storedFields || {}).filter(([, field]) => !field.systemOnly).map(([name]) => name),
    ...ENRICHABLE_BASE_FIELDS
  ]);
  for (const field of plugin.duplicateCheckFields || []) fields.delete(field);
  return fields;
}

/** Value each field of the plugin falls back to when the import fed it nothing. */
function schemaDefaults(plugin: PluginDefinition): Map<string, any> {
  const defaults = new Map<string, any>();
  for (const [name, field] of Object.entries(plugin.storedFields || {})) {
    if (field.default !== undefined && !isEmptyValue(field.default)) defaults.set(name, field.default);
  }
  return defaults;
}

/**
 * Fills the gaps of an item with data fetched from the plugin's provider, and returns
 * what was actually filled. The CSV always wins: an export carries the user's own
 * truth (their rating, their notes, the edition they own), the API only completes what
 * the export never carried (cover, description, external id, genres...).
 *
 * `staleDefaults` widens "gap" to the paths still holding the schema default. It is only
 * passed when this pass is the first to identify the item, where a default is what the
 * schema chose for lack of a match, not what the user meant.
 */
function fillEmptyFields(
  target: Record<string, any>,
  enriched: Record<string, any>,
  allowed: Set<string>,
  staleDefaults?: Map<string, any>
): Record<string, any> {
  const filled: Record<string, any> = {};
  for (const [key, value] of Object.entries(enriched)) {
    if (!allowed.has(key)) continue;
    if (isEmptyValue(value)) continue;
    if (!isEmptyValue(target[key]) && target[key] !== staleDefaults?.get(key)) continue;
    target[key] = value;
    filled[key] = value;
  }
  return filled;
}

/**
 * What a lookup by title found, for an item whose edition is already known. The hit may
 * well be another edition: it completes the item, but neither its id nor the source pair
 * pointing at it is written, else the same file read again would no longer know the item.
 */
function keepingEdition(plugin: PluginDefinition, enriched: Record<string, any>, item: Record<string, any>): Record<string, any> {
  const known = editionIdOf(plugin, item);
  if (known === null || editionIdOf(plugin, enriched) === known) return enriched;
  const { source, source_id, ...rest } = enriched;
  const idField = plugin.externalIdField!;
  // As the owner wrote it: the form ids compare in is not one the source always answers to.
  return { ...rest, [idField]: typeof known === 'number' ? known : String(item[idField]).trim() };
}

/** Rejects instead of hanging forever: providers have no timeout of their own. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`provider timed out after ${ms}ms`)), ms))
  ]);
}

/** What the row itself says about the item, used to recognize it among the hits. */
interface MatchTarget {
  title: string;
  year: string;
  creator: string;
}

/** Comparable form of a title or a name: case, accents and punctuation dropped. */
function normalizeForMatch(value: any): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** First four-digit year found in a value, 0 when there is none. */
function yearOf(value: any): number {
  const match = String(value ?? '').match(/\d{4}/);
  return match ? Number(match[0]) : 0;
}

const sameName = (a: string, b: string): boolean => a.includes(b) || b.includes(a);

/** How well one hit matches what the row already knows. Unknowns simply score nothing. */
function scoreCandidate(candidate: SearchResult, target: MatchTarget): number {
  let score = 0;

  const title = normalizeForMatch(candidate.title);
  const wantedTitle = normalizeForMatch(target.title);
  if (title && wantedTitle) {
    if (title === wantedTitle) score += 5;
    else if (sameName(title, wantedTitle)) score += 1;
  }

  // A gap of one year is normal: providers date a release, the file often dates the
  // edition owned. Beyond that it is another work, and the penalty must outweigh a
  // mere partial title match.
  const year = yearOf(candidate.year);
  const wantedYear = yearOf(target.year);
  if (year && wantedYear) {
    const gap = Math.abs(year - wantedYear);
    score += gap === 0 ? 4 : gap === 1 ? 2 : -3;
  }

  const creator = normalizeForMatch(candidate.creator);
  const wantedCreator = normalizeForMatch(target.creator);
  if (creator && wantedCreator) {
    score += sameName(creator, wantedCreator) ? 4 : -1;
  }

  return score;
}

/**
 * Picks the hit that matches the row rather than whatever the provider ranked first:
 * searching "Alien" on TMDB returns the 2021 series before the 1979 film.
 *
 * The match is reported as sure when the title is exact and nothing the row knows
 * contradicts it. Anything less deserves a second, narrower lookup.
 */
function pickBestMatch(results: SearchResult[], target: MatchTarget): { match: SearchResult | null; sure: boolean } {
  let match: SearchResult | null = null;
  let best = -Infinity;

  // Strictly greater keeps the provider's own ranking as the tie-breaker.
  for (const candidate of results || []) {
    const score = scoreCandidate(candidate, target);
    if (score > best) {
      best = score;
      match = candidate;
    }
  }
  if (!match) return { match: null, sure: false };

  const year = yearOf(match.year);
  const wantedYear = yearOf(target.year);
  const creator = normalizeForMatch(match.creator);
  const wantedCreator = normalizeForMatch(target.creator);

  const sure =
    normalizeForMatch(match.title) === normalizeForMatch(target.title) &&
    (!year || !wantedYear || Math.abs(year - wantedYear) <= 1) &&
    (!creator || !wantedCreator || sameName(creator, wantedCreator));

  return { match, sure };
}

/** How long to hold off after a provider says "too many requests", per attempt. */
const RATE_LIMIT_BACKOFF_MS = [3000, 8000, 20000];

const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms); });

/**
 * Pace of the whole import, in milliseconds between two items.
 *
 * It only ever slows down. Discogs allows a request a second and each item costs two or
 * three of them, so a file of any size will eventually be told off; when that happens the
 * pace loosens for the rest of the run rather than resetting each time. A small import
 * against a quiet provider stays as quick as it was, which a fixed conservative delay
 * would have cost everybody.
 */
class ImportPace {
  private delayMs: number;
  private readonly ceiling: number;
  rateLimitHits = 0;

  constructor(startMs: number) {
    this.delayMs = startMs;
    this.ceiling = Math.max(startMs, 5000);
  }

  get current(): number {
    return this.delayMs;
  }

  slowDown(): void {
    this.rateLimitHits++;
    this.delayMs = Math.min(Math.round(this.delayMs * 1.5) + 250, this.ceiling);
  }

  wait(): Promise<void> {
    return sleep(this.delayMs);
  }
}

/**
 * The row's code when the source reads it as one exact item (an ISBN for Hardcover), or
 * an empty string. Read after the plugin's own normalization, so a file that only filled
 * the ISBN column still counts: books copy it into the barcode on save.
 */
function exactLookupFor(plugin: PluginDefinition, source: SearchableSource | null, data: Record<string, any>): string {
  if (!source?.exactQuery) return '';
  const probe = { ...data };
  plugin.normalizeForSave?.(probe);
  const code = String(probe.barcode || '').trim();
  return code && source.exactQuery(code) ? code : '';
}

/**
 * Looks one item up on the plugin's own search provider and returns its details, or
 * null when nothing matches (a lookup failure never fails the import).
 *
 * A "too many requests" answer is waited out and tried again rather than counted as a
 * miss: giving up there is what left most of an imported collection without a cover, since
 * the refresh tools cannot rescue an item that was never linked to the provider.
 */
async function fetchEnrichment(
  plugin: PluginDefinition,
  source: SearchableSource,
  query: string,
  options: Record<string, any>,
  target: MatchTarget,
  exact: boolean,
  pace?: ImportPace
): Promise<Record<string, any> | null> {
  for (let attempt = 0; attempt <= RATE_LIMIT_BACKOFF_MS.length; attempt++) {
    try {
      return await enrichOnce(plugin, source, query, options, target, exact);
    } catch (err: any) {
      if (err?.status !== 429) {
        console.error(`[${plugin.id}] Enrichment failed for "${query}":`, err.message);
        return null;
      }
      // The backoff list has one entry fewer than there are attempts: the last one has
      // nothing left to wait for, and falls through to the message below rather than
      // being reported as a provider that simply broke.
      const wait = err.retryAfterMs || RATE_LIMIT_BACKOFF_MS[attempt];
      if (!wait) break;
      // Every hit widens the gap between items too, so the rest of the file stops
      // running into the same wall.
      pace?.slowDown();
      console.warn(`[${plugin.id}] Rate limited on "${query}", waiting ${Math.ceil(wait / 1000)}s (attempt ${attempt + 1}).`);
      await sleep(wait);
    }
  }
  console.error(`[${plugin.id}] Enrichment failed for "${query}": still rate limited after ${RATE_LIMIT_BACKOFF_MS.length + 1} attempts.`);
  return null;
}

async function enrichOnce(
  plugin: PluginDefinition,
  source: SearchableSource,
  query: string,
  options: Record<string, any>,
  target: MatchTarget,
  exact: boolean
): Promise<Record<string, any> | null> {
  {
    const timeoutMs = Math.max(ENRICH_TIMEOUT_MS, source.lookupTimeoutMs || 0);
    const search = (q: string) => withTimeout(source.search(q, options), timeoutMs);

    let { match, sure } = pickBestMatch(await search(query), target);

    // The source answered the identifier itself, so whatever it returned is that item
    // and nothing else is worth trying: a code it does not know, looked up again by
    // title, only ever lands on some other work that happens to share the words.
    if (exact) sure = true;

    // The bare title is what most providers match on: TMDB returns nothing at all for
    // "Inception Christopher Nolan". It is ambiguous on a generic title though, so when
    // the first pass leaves a doubt the creator carried by the row is worth a second,
    // narrower search. Providers that do not index it return nothing and the first pass
    // simply stands.
    if (!sure && target.creator && !normalizeForMatch(query).includes(normalizeForMatch(target.creator))) {
      const narrowed = pickBestMatch(await search(`${query} ${target.creator}`), target);
      if (narrowed.match && (narrowed.sure || !match)) match = narrowed.match;
    }
    if (!match) return null;

    // Handed back to getDetails() the way the confirm page does, so the details describe
    // the exact hit (the edition carrying the searched ISBN) rather than the work at large.
    const detailOptions = { ...(match.confirmQuery || {}), ...options };
    const details = await withTimeout(source.getDetails(String(match.id), detailOptions), timeoutMs);
    return { ...match, ...details, source: source.id, source_id: String(match.id) };
  }
}

/**
 * Runs a CSV import end to end. Answers the HTTP request immediately (202) and then
 * streams progress over socket.io, like the other bulk importers.
 */
export async function runCsvImport(req: any, res: any, spec: CsvImportSpec): Promise<void> {
  const { plugin } = spec;
  const csv = req.body?.csv;

  if (!spec.rows && !csv) {
    return res.status(400).json({ error: 'Missing CSV data' });
  }

  const ctx: CsvImportContext = {
    userId: req.user._id,
    collectionId: res.locals.activeCollectionId,
    isWishlist: req.body?.type === 'wishlist',
    body: req.body || {},
    req
  };
  const enrich = req.body?.enrich === true || req.body?.enrich === 'true';

  res.status(202).json({ success: true, message: 'Import started' });

  try {
    const records = spec.rows ?? parseCsvRecords(csv, spec.delimiter || ',');
    if (records.length === 0) {
      req.io.emit('import_error', { message: 'CSV file is empty or invalid' });
      return;
    }

    const columns = Object.keys(records[0]!);
    const missing = (spec.requiredColumns || []).filter(c => !columns.includes(c));
    if (missing.length > 0) {
      req.io.emit('import_error', { message: `Invalid CSV format: missing column(s) ${missing.join(', ')}` });
      return;
    }

    const rows = spec.accepts ? records.filter(row => spec.accepts!(row, ctx)) : records;
    if (rows.length === 0) {
      req.io.emit('import_finished', { count: 0, updated: 0, failed: 0 });
      return;
    }

    // One source answers for the whole file: a per-row choice would mean asking several
    // databases the same question, and the quota of the smallest one is what gives out.
    // Whichever the import screen picked, or the collection's first working choice, which
    // is also the add page's default. An id that names nothing falls back rather than
    // failing: the plugin importers post no source at all.
    const enrichSource = resolveSource(plugin, req.body?.source, res.locals.settings);
    const canEnrich = enrich && !!enrichSource;
    const pace = new ImportPace(spec.enrichDelayMs ?? 500);
    const allowed = enrichableFields(plugin);
    const defaults = schemaDefaults(plugin);

    let totalImported = 0;
    let totalUpdated = 0;
    let totalFailed = 0;
    let totalProcessed = 0;
    // Rows the provider was asked about and answered nothing useful for. Reported at the
    // end because an import that quietly leaves half a collection without a cover looks
    // like it worked, and the refresh tools cannot repair those afterwards.
    let totalUnenriched = 0;

    const conditionParts = conditionPartsFor(res.locals.settings, plugin);
    // The items the rows read so far are about, found in the collection or created, with
    // the condition the row gave.
    const conditionOfRow = new Map<string, unknown>();

    /**
     * The owned copy a row is about, if any: the one rated the same, else one no other row
     * is about. Two rows rated differently are thus two copies, while a file read again
     * adds nothing, whatever its items were rated since.
     */
    const ownedCopy = async (data: Record<string, any>): Promise<any | null> => {
      const found = await plugin.findDuplicate(ctx.collectionId, data);
      const parts = partsForKind(conditionParts, kindOf(plugin, data));
      const ratedAlike = (condition: unknown) => sameCondition(condition, data.condition, parts);
      const copy = await copyInSameState(plugin, found, item => ratedAlike(item.condition))
        || await copyInSameState(plugin, found, item => {
          const id = String(item._id);
          return !conditionOfRow.has(id) || ratedAlike(conditionOfRow.get(id));
        });
      if (copy) conditionOfRow.set(String(copy._id), data.condition);
      return copy;
    };

    /** Imports one row; returns what it did so the caller can keep the tallies. */
    const importRow = async (row: CsvRow): Promise<'created' | 'updated' | 'skipped'> => {
      const data = await spec.mapRow(row, ctx);
      if (!data || !data.title) return 'skipped';

      // A code the source resolves exactly is the only lookup worth making: a text query
      // would happily settle for a different book with a similar title.
      const exactCode = canEnrich ? exactLookupFor(plugin, enrichSource, data) : '';
      const query = exactCode || (spec.searchQuery ? spec.searchQuery(row, data) : data.title);
      const searchOptions = {
        language: metadataLanguage(req),
        ...(plugin.enrichSearchOptions ? plugin.enrichSearchOptions(data) : {}),
        ...(spec.searchOptions ? spec.searchOptions(row, data) : {})
      };

      // What the row claims about the item, so the right hit can be told apart from the
      // rest. Read off the mapped payload rather than the raw row: the mapping is what
      // knows which column was the title, the year or the creator.
      const target: MatchTarget = {
        title: String(data.title || ''),
        year: String(data.year ?? ''),
        creator: String((plugin.creatorField && data[plugin.creatorField]) || '')
      };

      // Duplicate detection is the plugin's own (format/region/zone aware), scoped to
      // the active collection, unless the target is the wishlist: that list has its own
      // contents and is never blocked by an item already owned.
      const existing = ctx.isWishlist
        ? await findWishlistDuplicate(plugin, ctx.collectionId, data)
        : await ownedCopy(data);

      if (existing) {
        // Re-running the same file with enrichment on is how one completes a library
        // imported in fast mode, so an item already there still gets its missing cover
        // and metadata rather than being skipped outright.
        if (!canEnrich || !query) return 'skipped';

        const enriched = await fetchEnrichment(plugin, enrichSource!, query, searchOptions, target, !!exactCode, pace);
        await pace.wait();
        if (!enriched) {
          totalUnenriched++;
          return 'skipped';
        }

        const current = existing.toObject ? existing.toObject() : existing;

        // An item that never matched anything holds schema defaults, not decisions: a
        // row the provider could not identify is stored as a movie because that is what
        // the DVD schema says. When this pass is the first to actually recognize the
        // item, those defaults have to give way, else a series would keep a movie type
        // alongside a series id, and TMDB answers that pair with a different work.
        const idField = plugin.externalIdField;
        const firstMatch = !!idField && isEmptyValue(current[idField]) && !isEmptyValue(enriched[idField]);

        const named = editionIdOf(plugin, data) !== null ? data : current;
        const patch = fillEmptyFields(current, keepingEdition(plugin, enriched, named), allowed, firstMatch ? defaults : undefined);
        if (Object.keys(patch).length === 0) return 'skipped';

        // A sync, not an edit: this branch only ever writes what the provider returned,
        // never what the row said. The importer's own rows land through create() below.
        await db.items.updateOne(eq('_id', idOf(existing._id)), { set: { ...patch, ...syncStamp() } }, { kind: plugin.kind });
        return 'updated';
      }

      if (canEnrich && query) {
        const enriched = await fetchEnrichment(plugin, enrichSource!, query, searchOptions, target, !!exactCode, pace);
        await pace.wait();
        if (enriched) {
          const unnamed = editionIdOf(plugin, data) === null;
          fillEmptyFields(data, keepingEdition(plugin, enriched, data), allowed);
          // A row too thin to recognize an item already owned (a title with no creator,
          // which is all a pasted list usually gives) is checked again with what the
          // source filled in, else the import would add a second copy of it.
          const find = (row: Record<string, any>) => ctx.isWishlist
            ? findWishlistDuplicate(plugin, ctx.collectionId, row)
            : ownedCopy(row);
          // The edition of a row that named none is only the source's guess: an item of
          // that title already there is the one meant, whatever its edition.
          const guessed = unnamed && editionIdOf(plugin, data) !== null;
          const known = await find(data)
            || (guessed ? await find({ ...data, [plugin.externalIdField!]: undefined }) : null);
          if (known) return 'skipped';
        } else {
          totalUnenriched++;
        }
      }

      // Same normalization hook the manual and edit forms go through, so an imported
      // item is stored exactly like a hand-added one (books keep isbn/barcode in sync,
      // LEGO mirrors its theme into genre...).
      plugin.normalizeForSave?.(data);

      // A file naming a shelf the collection already has must land on it rather than
      // beside it: "salon" in a CSV is the "Salon" the furniture holds. One lookup per
      // distinct value in the file, the rest served from the resolver's memory.
      if (data.location !== undefined) data.location = await resolveLocation(data.location);

      // The other formats of the edition, held to the type's own list as on the form.
      if (data.extra_formats !== undefined) {
        const extras = allowsExtraFormats(plugin) ? parseExtraFormats(data.extra_formats, plugin, data.format ?? data.media_type) : [];
        if (extras.length > 0) data.extra_formats = extras; else delete data.extra_formats;
      }

      // A price paid is an amount in a currency, the importer's, as when it is typed in.
      if (data.purchase_price !== undefined && data.purchase_price !== null && data.purchase_price !== '') {
        const amount = Number(String(data.purchase_price).replace(/\s/g, '').replace(',', '.'));
        if (Number.isFinite(amount) && amount >= 0) {
          data.purchase_price = Math.round(amount * 100) / 100;
          data.purchase_currency = ctx.req.user?.currency || 'USD';
        } else {
          delete data.purchase_price;
        }
      } else {
        delete data.purchase_price;
      }

      const created = await db.items.create({
        ...data,
        kind: plugin.kind,
        owner: ctx.userId,
        collection: ctx.collectionId,
        in_wishlist: ctx.isWishlist
      });
      conditionOfRow.set(String(created._id), data.condition);
      return 'created';
    };

    const resolveLocation = createShelfLocationResolver(ctx.collectionId);

    // Announce the size of the job before the first item: an enriched import spends
    // seconds per item, and the admin would otherwise stare at a frozen button.
    req.io.emit('import_progress', { current: 0, total: rows.length });

    for (const row of rows) {
      totalProcessed++;
      try {
        const outcome = await importRow(row);
        if (outcome === 'created') totalImported++;
        else if (outcome === 'updated') totalUpdated++;
      } catch (rowErr: any) {
        // One bad line (a value the schema rejects, a mapper that threw) must not cost
        // the user the whole file: it is logged and the import moves on.
        totalFailed++;
        console.error(`[${plugin.id}] CSV row skipped ("${(row['title'] || '').slice(0, 60)}"):`, rowErr.message);
      }
      req.io.emit('import_progress', { current: totalProcessed, total: rows.length });
    }

    if (totalFailed > 0) console.error(`[${plugin.id}] CSV import: ${totalFailed} row(s) skipped on error.`);
    if (totalUnenriched > 0) {
      console.warn(
        `[${plugin.id}] CSV import: ${totalUnenriched} item(s) came in without provider data` +
        (pace.rateLimitHits > 0 ? `, after ${pace.rateLimitHits} rate limit(s); pace ended at ${pace.current}ms.` : '.')
      );
    }
    req.io.emit('import_finished', {
      count: totalImported,
      updated: totalUpdated,
      failed: totalFailed,
      unenriched: totalUnenriched
    });
  } catch (err: any) {
    console.error(`[${plugin.id}] CSV import error:`, err);
    req.io.emit('import_error', { message: err.message });
  }
}
