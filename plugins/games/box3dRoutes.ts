import { db } from '../../core/db';
import { and, eq, idOf } from '../../core/db/query';
import { deleteUnusedManagedItemImages } from '../../core/itemImageStorage';
import { metadataLanguage } from '../../core/metadataLanguage';
import { fetchBox3dFor } from './box3dFetch';
import { isScreenScraperConfigured, screenScraperSearch, systemIdForPlatform, ScreenScraperCandidate } from './screenscraper';

/**
 * "Choisir une autre jaquette" on a game's page (#272): the games ScreenScraper finds for
 * its title, and the one picked, or no 3D box at all, or another try by the background
 * lookup. Editors only (declared with the routes), and only for a game of the collection
 * being looked at.
 */

export interface Box3dRouteDeps {
  findItem(id: string, collectionId: any): Promise<any | null>;
  candidates(item: any, language: string): Promise<ScreenScraperCandidate[]>;
  fetchFor(item: any, ssGameId: number, language: string): Promise<Record<string, any>>;
  save(item: any, fields: Record<string, any>): Promise<void>;
  cleanup(images: string[]): Promise<unknown>;
}

const ID = /^[0-9a-zA-Z_-]{1,64}$/;

export const box3dRouteStore: Box3dRouteDeps = {
  findItem: async (id, collectionId) => {
    if (!ID.test(id) || !collectionId) return null;
    try {
      return await db.items.findOne(and(eq('_id', idOf(id)), eq('collection', idOf(collectionId)), eq('kind', 'Game')));
    } catch {
      return null;
    }
  },
  candidates: async (item, language) => {
    const systemId = await systemIdForPlatform(String(item.platform || ''));
    return systemId ? screenScraperSearch(String(item.title || ''), systemId, language) : [];
  },
  fetchFor: (item, ssGameId, language) => fetchBox3dFor(item, ssGameId, language),
  save: async (item, fields) => {
    await db.items.updateOne(eq('_id', idOf(item._id)), { set: fields }, { kind: 'Game' } as any);
  },
  cleanup: images => deleteUnusedManagedItemImages(images)
};

const refused = (err: any) => (err?.status === 429 || err?.status === 430 ? 429 : 502);

/** GET /api/games/box3d/:id/candidates */
export function box3dCandidatesRoute(deps: Box3dRouteDeps = box3dRouteStore) {
  return async (req: any, res: any): Promise<void> => {
    const item = await deps.findItem(String(req.params.id || ''), res.locals.activeCollectionId);
    if (!item) { res.status(404).json({ success: false }); return; }
    if (!isScreenScraperConfigured()) { res.status(503).json({ success: false, error: 'unavailable' }); return; }
    try {
      const candidates = await deps.candidates(item, metadataLanguage(req));
      res.json({ success: true, candidates: candidates.map(c => ({ id: c.id, title: c.title, year: c.year || null, thumb: c.thumb })) });
    } catch (err: any) {
      console.error('[BOX3D] Candidates failed:', err?.message || err);
      res.status(refused(err)).json({ success: false, error: 'unavailable' });
    }
  };
}

/** POST /api/games/box3d/:id  body { game } | { none: true } | { retry: true } */
export function box3dChooseRoute(deps: Box3dRouteDeps = box3dRouteStore) {
  return async (req: any, res: any): Promise<void> => {
    const item = await deps.findItem(String(req.params.id || ''), res.locals.activeCollectionId);
    if (!item) { res.status(404).json({ success: false }); return; }
    const body = req.body || {};
    const old = [item.box3d_texture, item.box3d_thumb].filter((v): v is string => typeof v === 'string' && v !== '');

    let fields: Record<string, any>;
    if (body.none === true || body.none === 'true') {
      fields = { box3d_source: 'none', box3d_texture: '', box3d_thumb: '', box3d_geometry: '', box3d_region: '' };
    } else if (body.retry === true || body.retry === 'true') {
      // The background lookup takes it again within a minute.
      fields = { box3d_source: '', box3d_texture: '', box3d_thumb: '', box3d_geometry: '', box3d_region: '' };
    } else {
      const game = Number(body.game);
      if (!Number.isInteger(game) || game <= 0) { res.status(400).json({ success: false }); return; }
      try {
        fields = await deps.fetchFor(item, game, metadataLanguage(req));
      } catch (err: any) {
        console.error('[BOX3D] Choice failed:', err?.message || err);
        res.status(refused(err)).json({ success: false, error: 'unavailable' });
        return;
      }
    }

    await deps.save(item, fields);
    const gone = old.filter(image => image !== fields.box3d_texture && image !== fields.box3d_thumb);
    if (gone.length) await deps.cleanup(gone);
    res.json({ success: true });
  };
}
