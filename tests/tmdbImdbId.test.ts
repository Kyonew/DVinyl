import assert from 'node:assert/strict';
import test from 'node:test';
import { TMDBProvider } from '../plugins/dvds/tmdb';

// TMDB's /find answers an IMDB id with the films and shows it names. Stubbed here, so
// what is checked is the request and how the answer is read.
async function find(imdbId: string, answer: any) {
  const original = globalThis.fetch;
  const previous = process.env.TMDB_API_KEY;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as typeof fetch;
  process.env.TMDB_API_KEY = '0123456789abcdef';
  try {
    return { result: await new TMDBProvider().findByImdbId(imdbId, 'en'), urls };
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previous;
  }
}

test('an IMDB id is looked up on TMDB and gives the film it names', async () => {
  const { result, urls } = await find('TT1375666', { movie_results: [{ id: 27205 }], tv_results: [] });
  assert.deepEqual(result, { tmdb_id: 27205, media_type: 'movie' });
  const url = new URL(urls[0]!);
  assert.equal(url.pathname, '/3/find/tt1375666');
  assert.equal(url.searchParams.get('external_source'), 'imdb_id');
});

test('a show is found too, and marked as one', async () => {
  const { result } = await find('tt0903747', { movie_results: [], tv_results: [{ id: 1396 }] });
  assert.deepEqual(result, { tmdb_id: 1396, media_type: 'tv' });
});

test('an id TMDB does not know, or that is no IMDB id, gives null', async () => {
  assert.equal((await find('tt0000000', { movie_results: [], tv_results: [] })).result, null);
  const notImdb = await find('inception', {});
  assert.equal(notImdb.result, null);
  assert.equal(notImdb.urls.length, 0, 'nothing is asked for a value that is no IMDB id');
});
