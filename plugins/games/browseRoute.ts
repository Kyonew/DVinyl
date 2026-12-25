import path from 'node:path';
import { db } from '../../core/db';
import { and, eq } from '../../core/db/query';
import { conditionPartsFor, partsForKind } from '../../core/copyCondition';
import { buildSortTitle, confirmPathFor } from '../../core/helpers';
import { memberWishesFor } from '../../core/memberWishes';
import { issueQuickAddToken } from '../../core/quickAdd';
import { PluginDefinition } from '../../core/types';
import { shelfFilter } from '../../utils/visibilityHelper';
import { browseGames, countInList, idsForTitles, onPlatform, parseBrowseQuery, platformById, platformsBySlugs, searchPlatforms, PAGE_SIZE } from './igdbBrowse';

const VIEW = path.join(__dirname, 'views', 'browse.ejs');

/** What the shelf holds of one IGDB game: copies on the console browsed, and the other consoles it is on. */
export interface BrowseOwned {
  here: number;
  /** True when a copy on this console names the very game (IGDB id), not just its title. */
  exact: boolean;
  elsewhere: string[];
}

const igdbIdOf = (item: any): number | null => {
  const raw = item.source === 'igdb' ? item.source_id : item.igdb_id;
  const n = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
/** Whether this collection rates the condition of a game: it may have taken every part away. */
const ratesGames = (settings: any, plugin: PluginDefinition): boolean =>
  partsForKind(conditionPartsFor(settings, plugin), 'game').length > 0;
const quantityOf = (value: unknown) => {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

/**
 * The games on the shelf, sorted out for one console: by IGDB id, and by title for the
 * copies entered by hand. Consoles and accessories are left out: they are not games.
 */
export function ownedIndex(items: any[], platform: { name: string; abbreviation?: string; alternative_name?: string }) {
  const byId = new Map<number, any[]>();
  const byTitle = new Map<string, any[]>();
  const idsHere = new Set<number>();
  const titlesHere = new Set<string>();
  const handTitles = new Map<string, string>();
  for (const item of items) {
    if (item.item_kind === 'console' || item.item_kind === 'accessory') continue;
    const id = igdbIdOf(item);
    if (id) {
      byId.set(id, [...(byId.get(id) || []), item]);
      if (onPlatform(item.platform, platform)) idsHere.add(id);
    } else {
      const key = item.sort_title || buildSortTitle(item.title);
      if (key) byTitle.set(key, [...(byTitle.get(key) || []), item]);
      if (key && onPlatform(item.platform, platform)) {
        titlesHere.add(key);
        if (!handTitles.has(key)) handTitles.set(key, String(item.title || '').trim());
      }
    }
  }

  const ownedFor = (game: { id: unknown; title: string }): BrowseOwned | null => {
    const id = parseInt(String(game.id), 10);
    const exact = byId.get(id) || [];
    const near = byTitle.get(buildSortTitle(game.title)) || [];
    const copies = [...exact.map(item => ({ item, exact: true })), ...near.map(item => ({ item, exact: false }))];
    if (copies.length === 0) return null;
    const here = copies.filter(c => onPlatform(c.item.platform, platform));
    const elsewhere = [...new Set(copies
      .filter(c => !onPlatform(c.item.platform, platform))
      .map(c => String(c.item.platform || '').trim())
      .filter(name => name && name !== 'other'))];
    return {
      here: here.reduce((sum, c) => sum + quantityOf(c.item.quantity), 0),
      exact: here.some(c => c.exact),
      elsewhere
    };
  };

  // Games owned on this console, each counted once: by IGDB id, or by title when entered by hand.
  // The copies entered by hand have no IGDB id: hiding them takes looking them up by title.
  return { ownedFor, idsHere: [...idsHere], countHere: idsHere.size + titlesHere.size, titlesHere: [...handTitles.values()].filter(Boolean) };
}

/**
 * The IGDB ids on the collection's wishlist that count for this console: a wish for it,
 * or a wish for the game on no console in particular. A wish for another console is
 * another game to look for, and a wish entered by hand has no id to leave out.
 */
export function wishedIds(wishes: any[], platform: { name: string; abbreviation?: string; alternative_name?: string }): number[] {
  const ids = new Set<number>();
  for (const wish of wishes) {
    if (wish.item_kind === 'console' || wish.item_kind === 'accessory') continue;
    const id = igdbIdOf(wish);
    const anyConsole = !wish.platform || wish.platform === 'other';
    if (id && (anyConsole || onPlatform(wish.platform, platform))) ids.add(id);
  }
  return [...ids];
}

/** The wishes entered by hand that count for this console, by title, to be looked up on IGDB. */
export function wishedTitles(wishes: any[], platform: { name: string; abbreviation?: string; alternative_name?: string }): string[] {
  const titles = new Set<string>();
  for (const wish of wishes) {
    if (wish.item_kind === 'console' || wish.item_kind === 'accessory' || igdbIdOf(wish)) continue;
    const anyConsole = !wish.platform || wish.platform === 'other';
    const title = String(wish.title || '').trim();
    if (title && (anyConsole || onPlatform(wish.platform, platform))) titles.add(title);
  }
  return [...titles];
}

/**
 * The edit page of the copy a quick add just put on the shelf, to rate its condition: the
 * newest owned copy of that title on this console. Empty when it cannot be told.
 */
export function justAddedEditPath(items: any[], title: string, platform: { name: string; abbreviation?: string; alternative_name?: string }, routePrefix: string): string {
  const newest = items
    .filter(item => !item.in_wishlist && item.title === title && onPlatform(item.platform, platform))
    .sort((a, b) => new Date(b.added_at || 0).getTime() - new Date(a.added_at || 0).getTime())[0];
  return newest?._id ? `${routePrefix}/edit/${newest._id}` : '';
}

/**
 * The page of the list being looked at, for an add started from it to come back to (scan
 * mode), so the next game goes in from where the last one was. The notice of the last add
 * is dropped: the add coming back sets its own.
 */
export function browseReturnPath(originalUrl: string): string {
  const [base = '', query] = String(originalUrl || '').split('?');
  const params = new URLSearchParams(query || '');
  params.delete('added');
  params.delete('qty');
  params.delete('wish');
  params.delete('quick');
  const rest = params.toString();
  return rest ? `${base}?${rest}` : base;
}

/**
 * What a card needs after a quick add made without leaving the list: how many copies of
 * the game are now on this console, and the new copy's edit page when there is a
 * condition to rate.
 */
export function quickAddResult(items: any[], game: { id: unknown; title: string }, platform: { name: string; abbreviation?: string; alternative_name?: string }, routePrefix: string, ratesCondition: boolean) {
  const owned = ownedIndex(items, platform).ownedFor(game);
  return {
    here: owned ? owned.here : 0,
    exact: owned ? owned.exact : false,
    editPath: ratesCondition ? justAddedEditPath(items, game.title, platform, routePrefix) : ''
  };
}

/** GET /browse-games/added: quickAddResult() for the list's own script, as JSON. */
export function browseAddedRoute(plugin: PluginDefinition) {
  return async (req: any, res: any) => {
    const collectionId = res.locals.activeCollectionId;
    const title = typeof req.query.title === 'string' ? req.query.title.slice(0, 300) : '';
    const platform = await platformById(parseInt(String(req.query.platform), 10)).catch(() => null);
    if (!collectionId || !title || !platform) return res.status(400).json({ error: 'bad_request' });
    const items: any[] = await db.items.find(and(
      shelfFilter({
        collectionId,
        inWishlist: false,
        isAdmin: res.locals.collectionRole === 'admin',
        settings: res.locals.settings,
        keepInside: true
      }),
      eq('kind', plugin.kind)
    ));
    const ratesCondition = ratesGames(res.locals.settings, plugin);
    const result = quickAddResult(items, { id: req.query.id, title }, platform, plugin.routePrefix, ratesCondition);
    res.json({ ...result, editPath: result.editPath ? `${res.locals.baseUrl || ''}${result.editPath}` : '' });
  };
}

/** GET /browse-games: one console's games on IGDB, against what the collection holds. */
export function browseRoute(plugin: PluginDefinition) {
  return async (req: any, res: any) => {
    const browse = parseBrowseQuery(req.query);
    const collectionId = res.locals.activeCollectionId;
    const shelf = and(
      shelfFilter({
        collectionId,
        inWishlist: false,
        isAdmin: res.locals.collectionRole === 'admin',
        settings: res.locals.settings,
        keepInside: true
      }),
      eq('kind', plugin.kind)
    );

    const view: Record<string, any> = {
      plugin, browse, pageSize: PAGE_SIZE, currentType: `add-${plugin.id}`,
      consoles: [], platformResults: [], platform: null, games: [], total: 0, ownedHere: 0, ownedOutside: 0, wishedHere: 0,
      platformQuery: typeof req.query.pq === 'string' ? req.query.pq.trim().slice(0, 60) : '',
      // What the add this page was returned to saved, as on the add page.
      addedTitle: typeof req.query.added === 'string' ? req.query.added : '',
      addedQuantity: parseInt(String(req.query.qty || ''), 10) || 0,
      addedToWishlist: req.query.wish === '1',
      // A quick add to the collection skips the form: when this collection rates the condition
      // of a copy, the notice says it is not rated and offers the copy's edit page.
      addedEditPath: '',
      error: ''
    };

    try {
      const items: any[] = collectionId ? await db.items.find(shelf) : [];

      // The consoles on the shelf, as IGDB knows them, to pick from in one tap.
      const slugs = items
        .filter(i => i.item_kind === 'console' && typeof i.igdb_platform_slug === 'string')
        .map(i => i.igdb_platform_slug);
      const [consoles, platformResults, platform] = await Promise.all([
        platformsBySlugs(slugs),
        view.platformQuery ? searchPlatforms(view.platformQuery) : Promise.resolve([]),
        browse.platform ? platformById(browse.platform) : Promise.resolve(null)
      ]);
      Object.assign(view, { consoles, platformResults, platform });

      if (platform) {
        const from = encodeURIComponent(browseReturnPath(req.originalUrl));
        const quickToken = issueQuickAddToken(req.session);
        const ratesCondition = ratesGames(res.locals.settings, plugin);
        if (ratesCondition && req.query.quick === '1' && view.addedTitle && !view.addedToWishlist) {
          view.addedEditPath = justAddedEditPath(items, view.addedTitle, platform, plugin.routePrefix);
        }
        const { ownedFor, idsHere, countHere, titlesHere } = ownedIndex(items, platform);
        // The collection's own wishlist only, as the owned are its own shelf.
        const wishlist: any[] = collectionId ? await db.items.find(and(
          shelfFilter({
            collectionId,
            inWishlist: true,
            isAdmin: res.locals.collectionRole === 'admin',
            settings: res.locals.settings,
            keepInside: true
          }),
          eq('kind', plugin.kind)
        )) : [];
        const wished = wishedIds(wishlist, platform);
        const wishedByTitle = wishedTitles(wishlist, platform);
        view.wishedHere = wished.length + wishedByTitle.length;
        // What was entered by hand is found on IGDB by title, only when its switch is on.
        // A failed lookup leaves those games in the list rather than the page broken.
        const byTitle = async (on: boolean, titles: string[]) => on && titles.length > 0
          ? idsForTitles(platform.id, titles).catch(() => [] as number[])
          : [];
        const [ownedByTitle, wishedFound] = await Promise.all([
          byTitle(browse.hideOwned, titlesHere),
          byTitle(browse.hideWished, wishedByTitle)
        ]);
        // The owned games IGDB does not put in this list (no release known in the region,
        // a title filter...), so the counter does not promise more than the list can hide.
        const [{ games, total }, ownedInList] = await Promise.all([
          browseGames(browse, [...idsHere, ...ownedByTitle], [...wished, ...wishedFound]),
          countInList(browse, idsHere).catch(() => null)
        ]);
        view.ownedOutside = ownedInList === null ? 0 : Math.max(0, idsHere.length - ownedInList);
        const wishes = await memberWishesFor(plugin, req.user?._id, games);
        games.forEach((game: any, index: number) => {
          game.owned = ownedFor(game);
          game.memberWishes = wishes[index];
          const confirm = confirmPathFor(plugin.id, game);
          game.confirmPath = confirm ? `${confirm}${confirm.includes('?') ? '&' : '?'}platform=${encodeURIComponent(platform.name)}&from=${from}` : '';
          // The two quick-add buttons: the same page, saving itself (see core/quickAdd.ts).
          game.quickPaths = game.confirmPath ? {
            collection: `${game.confirmPath}&quick=collection&qt=${quickToken}`,
            wishlist: `${game.confirmPath}&quick=wishlist&qt=${quickToken}`
          } : null;
        });
        Object.assign(view, { games, total, ownedHere: countHere });
      }
    } catch (err: any) {
      console.error('Browse games error:', err.message);
      view.error = req.t('browse_games.error');
    }

    res.render(VIEW, view);
  };
}
