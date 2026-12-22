import { PluginApiRoute } from '../../core/types';
import { db } from '../../core/db';
import { and, eq, filled, idOf } from '../../core/db/query';
import { visibilityFilter } from '../../utils/visibilityHelper';
import { fetchYgoprodeckCard } from './ygoprodeck';

async function getCollectionIds(req: any, res: any) {
  try {
    // A card added by hand has no YGOPRODeck id to price, so it is left out of the run.
    const items = await db.items.find(and(
      eq('collection', idOf(res.locals.activeCollectionId)),
      eq('in_wishlist', false),
      visibilityFilter(res.locals.isCollectionAdmin, res.locals.settings),
      eq('kind', 'Yugioh'),
      filled('ygo_card_id')
    ), { fields: ['ygo_card_id', 'quantity', 'purchase_price', 'purchase_currency'] });
    res.json({ success: true, albums: items });
  } catch (err: any) {
    console.error('API Yu-Gi-Oh Collection IDs error:', err.message);
    res.status(500).send(req.t('errors.generic_server_error'));
  }
}

async function getEstimate(req: any, res: any) {
  try {
    // Prices are per-card, not per-printing, so only the numeric id segment matters here.
    const [numericId] = String(req.params.cardId).split('::');
    const card = await fetchYgoprodeckCard(numericId!);
    const prices = card.card_prices?.[0] || {};
    const userCurrency = res.locals.user.currency || 'USD';

    // views/collection.ejs sums `price.value` and labels the total with the user's own
    // currency, ignoring the `currency` we return here - and none of YGOPRODeck's price
    // fields are currency-selectable. Trying the source that matches the user's currency
    // first at least reduces the mismatch for EUR users (cardmarket_price is the only
    // non-USD source available).
    const chain: Array<[string, string]> = userCurrency === 'EUR'
      ? [
          ['cardmarket_price', 'EUR'],
          ['tcgplayer_price', 'USD'],
          ['ebay_price', 'USD'],
          ['amazon_price', 'USD'],
          ['coolstuffinc_price', 'USD']
        ]
      : [
          ['tcgplayer_price', 'USD'],
          ['cardmarket_price', 'EUR'],
          ['ebay_price', 'USD'],
          ['amazon_price', 'USD'],
          ['coolstuffinc_price', 'USD']
        ];

    for (const [key, currency] of chain) {
      const raw = (prices as any)[key];
      const value = raw ? parseFloat(raw) : 0;
      if (value > 0) {
        return res.json({ success: true, source: 'ygoprodeck', price: { value, currency }, details: key });
      }
    }
    res.json({ success: false, error: 'Unavailable' });
  } catch (err: any) {
    console.error('Yu-Gi-Oh estimation server error:', err.message);
    res.json({ success: false, error: 'Server error' });
  }
}

export const yugiohApiRoutes: PluginApiRoute[] = [
  { method: 'get', path: '/api/yugioh/collection/ids', handler: getCollectionIds },
  { method: 'get', path: '/api/yugioh/estimate/:cardId', handler: getEstimate }
];
