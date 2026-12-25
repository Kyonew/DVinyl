import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SUPPORTED_CURRENCIES } from '../config/constants';
import { musicApiRoutes } from '../plugins/music/apiRoutes';
import { DISCOGS_CURRENCIES } from '../plugins/music/constants';

const estimate = musicApiRoutes.find(r => r.path === '/api/estimate/:discogsId')!.handler as any;

/** Runs the route for a reader on `currency`, against a Discogs that refuses what it does not quote. */
async function priceFor(currency: string): Promise<{ asked: (string | null)[]; reply: any }> {
  const original = globalThis.fetch;
  const asked: (string | null)[] = [];
  globalThis.fetch = (async (url: string) => {
    const wanted = new URL(url).searchParams.get('curr_abbr');
    if (wanted) asked.push(wanted);
    if (!wanted || !DISCOGS_CURRENCIES.includes(wanted)) return new Response('{}', { status: 400 });
    return new Response(JSON.stringify({ lowest_price: { value: 10, currency: wanted }, num_for_sale: 3 }), { status: 200 });
  }) as typeof fetch;
  try {
    let reply: any;
    const res = { locals: { user: { currency } }, json: (body: any) => { reply = body; } };
    await estimate({ params: { discogsId: '1' }, query: {}, t: (key: string) => key }, res);
    return { asked, reply };
  } finally {
    globalThis.fetch = original;
  }
}

test('a music estimate is asked in the currency of the reader', async () => {
  const { asked, reply } = await priceFor('GBP');
  assert.deepEqual(asked, ['GBP']);
  assert.deepEqual(reply.price, { value: 10, currency: 'GBP' });
});

test('a reader on a currency Discogs refuses gets a price in US dollars, labeled as such', async () => {
  const { asked, reply } = await priceFor('RUB');
  assert.deepEqual(asked, ['USD']);
  assert.deepEqual(reply.price, { value: 10, currency: 'USD' });
});

test('every currency Discogs quotes can be picked', () => {
  for (const code of DISCOGS_CURRENCIES) assert.ok((SUPPORTED_CURRENCIES as readonly string[]).includes(code), code);
});
