import { AsyncLocalStorage } from 'node:async_hooks';
import { DRIVER } from './db';
import { encode, RecordChange } from './db/sqlite/database';
import { table } from './db/sqlite/items';
import { plain } from './db/sqlite/engine';
import { activeIntegrations } from './integrations';
import { registry } from './registry';
import { ItemListener } from './types';

/**
 * Telling plugins and integrations what happened to the items (ItemListener in
 * core/types.ts).
 *
 * Changes are read where every write ends up, the items table, once they are committed:
 * whatever wrote them (a form, an import, a sync) needs to know nothing about it. They are
 * then handed over on the side, so a listener can neither fail nor slow down a save.
 *
 * Best effort on purpose: what is waiting when the server stops is lost. A listener that
 * must not miss anything also needs a full pass of its own, at start for instance.
 */

/** What an item says, as opposed to what the app notes down about it. */
const BOOKKEEPING = new Set([
  '_id', '__v', 'updated_at', 'modified_at', 'modified_by', 'synced_at', 'sort_title', 'sort_creator',
  'kept_fields', 'import_filled', 'source_values', 'image_origins', 'image_download_failed'
]);

// Several writes follow one save (the values, then the fields kept by hand, then a copied
// picture): one event a moment later tells them all.
const SETTLE_MS = 500;
// How long a listener may take over one event before the next one is handed to it.
const HANDLER_TIMEOUT_MS = 30 * 1000;

interface Origin {
  /** The listener whose own code is writing. */
  source?: string;
  /** Set during a restore, told as one event rather than item by item. */
  restore?: { touched: boolean; over: boolean };
}

/** What one writer did to an item: the listener whose code it was, '' for anyone else. */
interface Step { source: string; before: any | null; after: any | null }

type Named = ItemListener & { id: string };

const origin = new AsyncLocalStorage<Origin>();
// The steps each item went through since the last events, by id, oldest first.
const pending = new Map<string, Step[]>();
const lines = new Map<string, Promise<void>>();
let timer: NodeJS.Timeout | null = null;

// Entries of a list get a new id whenever a form posts them again: not a change.
const comparable = (value: any): string => encode(withoutIds(value)) ?? '';
function withoutIds(value: any): any {
  if (Array.isArray(value)) return value.map(withoutIds);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_id').map(([key, v]) => [key, withoutIds(v)]));
  }
  return value;
}

/**
 * The fields that differ between two states of an item, the collection's own fields as
 * `extra.<name>`. What the app notes down about an item (dates, sort keys) is left out.
 */
export function changedFields(before: any | null, after: any | null): string[] {
  const differ = (a: any, b: any, prefix = ''): string[] =>
    [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])]
      .filter(key => prefix || !BOOKKEEPING.has(key))
      .filter(key => a?.[key] !== b?.[key] && comparable(a?.[key]) !== comparable(b?.[key]))
      .map(key => prefix + key);
  return differ(before, after).flatMap(key =>
    (key === 'extra' ? differ(before?.extra, after?.extra, 'extra.') : [key]));
}

function listeners(): Named[] {
  return [
    // A type hears about its own items unless it names others, an integration about all.
    ...registry.getAll().map(p => ({ plugin: p, kinds: p.listensTo || [p.kind] })),
    ...activeIntegrations().map(i => ({ plugin: i, kinds: i.listensTo }))
  ]
    .filter(({ plugin }) => plugin.onItemSaved || plugin.onItemDeleted || plugin.onItemsRestored)
    .map(({ plugin, kinds }) => {
      const named: Named = { id: plugin.id };
      if (kinds) named.listensTo = kinds;
      if (plugin.onItemSaved) named.onItemSaved = plugin.onItemSaved.bind(plugin);
      if (plugin.onItemDeleted) named.onItemDeleted = plugin.onItemDeleted.bind(plugin);
      if (plugin.onItemsRestored) named.onItemsRestored = plugin.onItemsRestored.bind(plugin);
      return named;
    });
}

/** Hands one event to a listener, after those it was already given. Never throws. */
function tell(listener: Named, what: string, call: () => void | Promise<void>): void {
  const run = async () => {
    let limit: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        origin.run({ source: listener.id }, async () => call()),
        new Promise((_, reject) => {
          limit = setTimeout(() => reject(new Error(`no answer after ${HANDLER_TIMEOUT_MS / 1000}s`)), HANDLER_TIMEOUT_MS);
          limit.unref();
        })
      ]);
    } catch (err: any) {
      console.error(`[ITEM EVENTS] ${listener.id}, ${what}:`, err?.message || err);
    } finally {
      clearTimeout(limit);
    }
  };
  lines.set(listener.id, (lines.get(listener.id) || Promise.resolve()).then(run));
}

/**
 * What a listener is to be told of an item, null for nothing. Its own steps are set aside:
 * they are neither listed nor told, but the item it gets is always the latest one.
 */
export function eventFor(listenerId: string, steps: Step[]): { created: boolean; changed: string[]; previous: any | null; item: any; deleted: boolean } | null {
  const others = steps.filter(step => step.source !== listenerId);
  const first = others[0];
  const last = steps[steps.length - 1];
  if (!first || !last) return null;
  if (!last.after) {
    // Gone. Nothing to say of an item that came and went in between, nor of its own deletion.
    if (last.source === listenerId || !steps[0]!.before) return null;
    return { created: false, changed: [], previous: null, item: last.before, deleted: true };
  }
  const changed = [...new Set(others.flatMap(step => changedFields(step.before, step.after)))];
  if (changed.length === 0) return null;
  return { created: !first.before, changed, previous: first.before, item: last.after, deleted: false };
}

function flush(): void {
  timer = null;
  const events = [...pending.values()];
  pending.clear();
  const all = listeners();
  for (const steps of events) {
    const latest = steps[steps.length - 1]!;
    const known = latest.after || latest.before;
    if (!known) continue;
    const kind = String(known.kind || '');
    const collection = String(known.collection || '');
    for (const listener of all) {
      if (listener.listensTo && !listener.listensTo.includes(kind)) continue;
      const event = eventFor(listener.id, steps);
      if (!event) continue;
      const { item, previous, created, changed } = event;
      // Each listener gets copies of its own: none can change what another one reads, nor
      // the records the store serves from memory.
      if (event.deleted) {
        if (listener.onItemDeleted) tell(listener, `item ${item._id} deleted`, () => listener.onItemDeleted!(plain(item), { kind, collection }));
      } else if (listener.onItemSaved) {
        tell(listener, `item ${item._id} saved`, () => listener.onItemSaved!(plain(item),
          { kind, collection, created, changed, previous: previous ? plain(previous) : null }));
      }
    }
  }
}

function collect(changes: RecordChange[]): void {
  const { source = '', restore } = origin.getStore() || {};
  // Work a restore left running after it (a picture being copied) is told as usual.
  if (restore && !restore.over) {
    restore.touched = true;
    return;
  }
  for (const { id, before, after } of changes) {
    const steps = pending.get(id);
    const last = steps?.[steps.length - 1];
    if (!steps) pending.set(id, [{ source, before, after }]);
    else if (last!.source === source) last!.after = after;
    else steps.push({ source, before, after });
  }
  if (!timer && pending.size > 0) {
    timer = setTimeout(flush, SETTLE_MS);
    timer.unref();
  }
}

/** Starts telling the listeners about changes. Called at boot, once the migrations are done. */
export function startItemEvents(): void {
  const names = listeners().map(l => l.id);
  if (names.length === 0) return;
  if (DRIVER !== 'sqlite') {
    console.warn(`[ITEM EVENTS] Only available on SQLite: ${names.join(', ')} will hear nothing.`);
    return;
  }
  table.onCommit = collect;
}

/** Runs a plugin's own code so that what it writes, now or from its timers, is not told back to it. */
export function runAs(id: string, work: () => unknown): Promise<void> {
  return origin.run({ source: id }, async () => { await work(); });
}

/**
 * Runs a restore, which wipes the items and writes them all again: told as one event at
 * the end, for a listener to read everything afresh. `collection` is null when the whole
 * instance was restored.
 */
export async function duringRestore<T>(collection: string | null, work: () => Promise<T>): Promise<T> {
  const restore = { touched: false, over: false };
  try {
    return await origin.run({ restore }, work);
  } finally {
    restore.over = true;
    if (restore.touched) {
      for (const listener of listeners()) {
        if (listener.onItemsRestored) tell(listener, 'items restored', () => listener.onItemsRestored!({ collection }));
      }
    }
  }
}
