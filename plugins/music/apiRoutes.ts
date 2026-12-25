import { PluginApiRoute } from '../../core/types';
import { db } from '../../core/db';
import { and, asc, eq, idOf, isId, missing, ne, or } from '../../core/db/query';
import { visibilityFilter } from '../../utils/visibilityHelper';
import { editStamp } from '../../core/helpers';
import { cleanArtists } from './pressing';
import { DISCOGS_CURRENCIES } from './constants';

const fetchJson = async (url: string, options?: RequestInit): Promise<any> => {
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }
  return response.json();
};

// GET ALL COLLECTION DISCOGS IDs (used for global estimates)
async function getCollectionIds(req: any, res: any) {
  try {
    const albums = await db.items.find(and(
      eq('collection', idOf(res.locals.activeCollectionId)),
      eq('in_wishlist', false),
      visibilityFilter(res.locals.isCollectionAdmin, res.locals.settings),
      or(eq('kind', 'Music'), missing('kind'))
    ), { fields: ['discogs_id', 'quantity', 'purchase_price', 'purchase_currency'] });

    console.log(`📦 Global estimate: ${albums.length} albums sent to front-end.`);
    res.json({ success: true, albums });
  } catch (err: any) {
    console.error("API Collection IDs error:", err.message);
    res.status(500).send(req.t('errors.generic_server_error'));
  }
}

// ESTIMATE ROUTE (Discogs API)
async function getEstimate(req: any, res: any) {
  try {
    const discogsId = req.params.discogsId;
    const token = process.env.DISCOGS_TOKEN;
    // Asked for a currency it does not quote, Discogs answers with an error and no price at
    // all. US dollars then: the price comes back labeled with the currency it is in.
    const wanted = res.locals.user.currency || 'USD';
    const userCurrency = DISCOGS_CURRENCIES.includes(wanted) ? wanted : 'USD';

    // PLAN A: Active marketplace prices
    try {
      const statsRes = await fetch(`https://api.discogs.com/marketplace/stats/${discogsId}?curr_abbr=${userCurrency}&token=${token}`, {
        headers: { 'User-Agent': 'DVinylApp/1.0' }
      });

      if (statsRes.ok) {
        const statsData = await statsRes.json() as any;

        // Verify there's a non-zero lowest price
        if (statsData.lowest_price && statsData.lowest_price.value > 0) {
          return res.json({
            success: true,
            source: 'market',
            price: statsData.lowest_price,
            details: `${statsData.num_for_sale} ${req.t('detail.for_sale')}`
          });
        }
      }
    } catch (e) {
      // ignore
    }

    // PLAN B: Price suggestions / historical fallback
    try {
      const suggRes = await fetch(`https://api.discogs.com/marketplace/price_suggestions/${discogsId}?token=${token}`, {
        headers: { 'User-Agent': 'DVinylApp/1.0' }
      });

      if (suggRes.ok) {
        const suggData = await suggRes.json() as any;
        const keys = Object.keys(suggData);

        const condition = ((req.query.condition as string) || '').toUpperCase();
        let targetKey = '';

        if (condition && condition !== 'GENERIC') {
          if (condition === 'M') {
            targetKey = keys.find(k => k.toLowerCase().includes('mint (m)')) || '';
          } else if (condition === 'NM') {
            targetKey = keys.find(k => k.toLowerCase().includes('near mint')) || '';
          } else if (condition === 'VG+') {
            targetKey = keys.find(k => k.toLowerCase().includes('very good plus')) || '';
          } else if (condition === 'VG') {
            targetKey = keys.find(k => k.toLowerCase().includes('very good (vg)')) || '';
          } else if (condition === 'G+') {
            targetKey = keys.find(k => k.toLowerCase().includes('good plus')) || '';
          } else if (condition === 'G') {
            targetKey = keys.find(k => k.toLowerCase().includes('good (g)')) || '';
          } else if (condition === 'F') {
            targetKey = keys.find(k => k.toLowerCase().includes('fair (f)')) || '';
          } else if (condition === 'P') {
            targetKey = keys.find(k => k.toLowerCase().includes('poor (p)')) || '';
          }
        }

        if (!targetKey) {
          const vgKey = keys.find(k => k.toLowerCase().includes('very good plus'));
          const mintKey = keys.find(k => k.toLowerCase().includes('mint (m)'));
          targetKey = vgKey || mintKey || keys[0] || '';
        }

        const bestPrice = targetKey ? suggData[targetKey] : null;

        if (bestPrice && bestPrice.value > 0) {
          let gradeLabel = 'VG+';
          if (targetKey.toLowerCase().includes('near mint')) gradeLabel = 'NM';
          else if (targetKey.toLowerCase().includes('mint (m)')) gradeLabel = 'M';
          else if (targetKey.toLowerCase().includes('very good (vg)')) gradeLabel = 'VG';
          else if (targetKey.toLowerCase().includes('good plus')) gradeLabel = 'G+';
          else if (targetKey.toLowerCase().includes('good (g)')) gradeLabel = 'G';
          else if (targetKey.toLowerCase().includes('fair (f)')) gradeLabel = 'F';
          else if (targetKey.toLowerCase().includes('poor (p)')) gradeLabel = 'P';

          return res.json({
            success: true,
            source: 'history',
            price: bestPrice,
            details: `Based on historical data (${gradeLabel})`
          });
        }
      }
    } catch (e) {
      // ignore
    }

    res.json({ success: false, error: "Unavailable" });
  } catch (err: any) {
    console.error("Estimation server error:", err.message);
    res.json({ success: false, error: "Server error" });
  }
}

// SAVE A COLLECTION VALUE SNAPSHOT (called client-side after the Estimate modal finishes)
async function saveEstimateSnapshot(req: any, res: any) {
  try {
    const { value, minValue, maxValue, itemCount } = req.body || {};

    if (
      typeof value !== 'number' || typeof minValue !== 'number' ||
      typeof maxValue !== 'number' || typeof itemCount !== 'number'
    ) {
      return res.status(400).json({ success: false, error: 'invalid_payload' });
    }

    // An estimate that left out items hidden from this member is not what the collection is
    // worth. When everyone has the same items hidden, all estimates cover the same ones.
    const visible = visibilityFilter(res.locals.isCollectionAdmin, res.locals.settings);
    if (visible.op !== 'all' && !res.locals.settings.visibility.applyToAdmin) {
      return res.json({ success: true, saved: false });
    }

    // Stamped here rather than taken from the payload: getEstimate above asks Discogs for
    // prices in this same setting, so it is the currency the numbers are actually in, and
    // reading the history back uses the same source. A client sending its own value could
    // otherwise file a snapshot under a currency the reader never looks for.
    const currency = res.locals.user.currency || 'USD';

    await db.priceHistory.create({
      collection: res.locals.activeCollectionId,
      value,
      minValue,
      maxValue,
      currency,
      itemCount
    });

    res.json({ success: true });
  } catch (err: any) {
    console.error('[ERR] saveEstimateSnapshot:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
}

// COLLECTION VALUE HISTORY (chart data source)
async function getEstimateHistory(req: any, res: any) {
  try {
    // History is collection-scoped but the estimate runs in the currency of whoever asked
    // for it, so a collection whose members differ on that holds several series at once.
    // Only the reader's own is returned: nothing here converts between currencies, and
    // drawing them as one line would invent a trend that never happened.
    const currency = res.locals.user.currency || 'USD';
    const collection = res.locals.activeCollectionId;

    const snapshots = (await db.priceHistory.find(
      and(eq('collection', idOf(collection)), eq('currency', currency)),
      { sort: [asc('capturedAt')], fields: ['capturedAt', 'value', 'minValue', 'maxValue', 'currency', 'itemCount'] }
    )).map(({ _id, ...snapshot }: any) => snapshot);

    // What the scope above left out, so the page can say the history exists in another
    // currency instead of the "run it twice" invitation meant for a collection with none.
    const otherCurrencies = await db.priceHistory.distinct('currency', and(eq('collection', idOf(collection)), ne('currency', currency)));

    res.json({ success: true, currency, snapshots, otherCurrencies });
  } catch (err: any) {
    console.error('[ERR] getEstimateHistory:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
}


// DISCOGS IMAGE GALLERY
//
// Not the same pictures as a cover search: this walks the top release matches and returns
// every image each one holds, which for a record means the back, the labels, the inner
// sleeve and the vinyl itself. What a collector of the physical object actually wants,
// and why music has always had a second image service behind the first.
export async function discogsGalleryImages(query: string): Promise<string[]> {
  const headers = {
    'User-Agent': 'DVinylApp/2.0',
    Authorization: `Discogs token=${process.env.DISCOGS_TOKEN || ''}`,
  };

  const searchRes = await fetchJson(
    `https://api.discogs.com/database/search?q=${encodeURIComponent(query)}&type=release&per_page=3`,
    { headers }
  );

  const galleries = await Promise.all((searchRes.results || []).map(async (item: any) => {
    try {
      const detail = await fetchJson(`https://api.discogs.com/releases/${item.id}`, { headers });
      return (detail.images || []).map((img: any) => img.resource_url);
    } catch (e) {
      // One release refusing to load is not worth losing the other two over.
      return [];
    }
  }));

  return [...new Set(galleries.flat())];
}

// Kept as an endpoint of its own: it is what secondaryImageSearchPath used to point at,
// and a third-party plugin or an instance still declaring that path reaches it here.
async function searchDiscogsGallery(req: any, res: any) {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    res.json(await discogsGalleryImages(q));
  } catch (err: any) {
    console.error('[ERR] Discogs Global Gallery:', err.message);
    res.status(500).json({ error: 'ERROR Discogs search' });
  }
}

// BULK BARCODE ↔ DISCOGS_ID TOOL (admin utility)
async function batchUpdateBarcodes(req: any, res: any) {
  try {
    const { barcodeList } = req.body;
    if (!barcodeList) return res.redirect('/admin?msg=error');

    const lines = barcodeList
      .split('\n')
      .map((l: string) => l.trim())
      .filter((l: string) => l.includes(':'));
    let count = 0;

    for (const line of lines) {
      const [discogsId, barcode] = line.split(':').map((s: string) => s.trim());
      if (discogsId && barcode) {
        const result = await db.items.updateMany(
          and(eq('discogs_id', parseInt(discogsId)), eq('kind', 'Music'), eq('collection', idOf(res.locals.activeCollectionId))),
          { set: { barcode: barcode, barcode_locked: true, ...editStamp(req.user._id) } }
        );
        count += result.modified;
      }
    }

    res.redirect(`/admin?msg=batch_barcode_success&count=${count}`);
  } catch (err) {
    console.error('[ERR] batch-update-barcodes', err);
    res.redirect('/admin?msg=error');
  }
}


// PER-TRACK USER METADATA (rating, tags, notes, bpm, key)
async function updateTrackMeta(req: any, res: any) {
  try {
    const { id, trackId } = req.params;
    if (!isId(id) || !isId(trackId)) {
      return res.status(404).json({ success: false, error: 'Not found' });
    }

    const set: Record<string, any> = {};
    const unset: string[] = [];
    const body = req.body || {};

    if ('rating' in body) {
      const rating = Number(body.rating);
      if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
        return res.status(400).json({ success: false, error: 'Invalid rating' });
      }
      if (rating === 0) unset.push('rating');
      else set.rating = rating;
    }
    if ('bpm' in body) {
      const bpm = Number(body.bpm);
      if (body.bpm === '' || body.bpm === null) unset.push('bpm');
      else if (!Number.isFinite(bpm) || bpm <= 0 || bpm > 1000) {
        return res.status(400).json({ success: false, error: 'Invalid bpm' });
      } else set.bpm = bpm;
    }
    if ('key' in body) set.key = String(body.key || '').slice(0, 20);
    if ('notes' in body) set.notes = String(body.notes || '').slice(0, 2000);
    if ('lyrics' in body) {
      const lyrics = String(body.lyrics || '').trim().slice(0, 20000);
      if (lyrics) set.lyrics = lyrics;
      else unset.push('lyrics'); // emptying the field clears the cache too
    }
    if ('tags' in body) {
      const tags = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(',');
      set.tags = tags
        .map((t: any) => String(t).trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 20);
    }

    if (Object.keys(set).length === 0 && unset.length === 0) {
      return res.status(400).json({ success: false, error: 'Nothing to update' });
    }

    // Rating, key, notes and the rest are typed in by hand, so they count as an edit of
    // the item that carries the track.
    const result = await db.items.updateListRecord(
      and(eq('_id', id), eq('collection', idOf(res.locals.activeCollectionId)), eq('kind', 'Music')),
      { list: 'tracklist', where: { _id: trackId }, set, unset },
      { set: editStamp(req.user._id) },
      { kind: 'Music' }
    );
    if (result.matched === 0) {
      return res.status(404).json({ success: false, error: 'Not found' });
    }
    res.json({ success: true });
  } catch (err: any) {
    console.error('[ERR] track meta update:', err.message);
    res.status(500).json({ success: false, error: 'Server error' });
  }
}

// TRACK LYRICS (lyrics.ovh, best effort, cached on the track subdocument)
async function getTrackLyrics(req: any, res: any) {
  try {
    const { id, trackId } = req.params;
    if (!isId(id) || !isId(trackId)) {
      return res.status(404).json({ success: false, error: 'Not found' });
    }

    const item: any = await db.items.findOne(
      and(eq('_id', id), eq('collection', idOf(res.locals.activeCollectionId)), eq('kind', 'Music')),
      { fields: ['artist', 'tracklist'] }
    );
    const track = (item?.tracklist || []).find((t: any) => idOf(t._id) === trackId);
    if (!track) return res.status(404).json({ success: false, error: 'Not found' });

    if (track.lyrics) {
      return res.json({ success: true, lyrics: track.lyrics, cached: true });
    }

    // A name typed or imported with the number Discogs gives homonyms: lyrics.ovh won't know it.
    // A compilation's own artist ("Various") sings none of its tracks.
    const artist = cleanArtists(track.artist || item.artist);
    const title = String(track.title || '').trim();
    if (!artist || !title) return res.json({ success: false, error: 'not_found' });

    const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return res.json({ success: false, error: 'not_found' });

    const data: any = await response.json();
    const lyrics = String(data.lyrics || '').trim();
    if (!lyrics) return res.json({ success: false, error: 'not_found' });

    // Written as a Music item: only that type stores a tracklist.
    await db.items.updateListRecord(
      and(eq('_id', id), eq('kind', 'Music')),
      { list: 'tracklist', where: { _id: trackId }, set: { lyrics } },
      {},
      { kind: 'Music' }
    );
    res.json({ success: true, lyrics });
  } catch (err: any) {
    // lyrics.ovh is a community service and flaky: report as a soft miss, never a 500
    console.error('[ERR] lyrics fetch:', err.message);
    res.json({ success: false, error: 'unavailable' });
  }
}

export const musicApiRoutes: PluginApiRoute[] = [
  { method: 'get', path: '/api/collection/ids', handler: getCollectionIds },
  { method: 'post', path: '/api/album/:id/track/:trackId/meta', requireEditor: true, handler: updateTrackMeta },
  { method: 'get', path: '/api/album/:id/track/:trackId/lyrics', handler: getTrackLyrics },
  { method: 'get', path: '/api/estimate/history', handler: getEstimateHistory },
  { method: 'get', path: '/api/estimate/:discogsId', handler: getEstimate },
  { method: 'post', path: '/api/estimate/snapshot', requireEditor: true, handler: saveEstimateSnapshot },
  { method: 'get', path: '/api/search-discogs-gallery', requireAdmin: true, handler: searchDiscogsGallery },
  { method: 'post', path: '/api/batch-update-barcodes', requireAdmin: true, handler: batchUpdateBarcodes }
];
