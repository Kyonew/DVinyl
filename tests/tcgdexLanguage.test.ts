import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pokemonPlugin from '../plugins/pokemon/index';
import { fetchTcgdexCard, TcgdexProvider } from '../plugins/pokemon/tcgdex';

const image = (language: string, id: string) => `https://assets.tcgdex.net/${language}/${id}`;

const CARDS: Record<string, any[]> = {
  fr: [
    { id: 'base1-4', localId: '4', name: 'Dracaufeu', image: image('fr', 'base1-4'), category: 'Pokémon', rarity: 'Rare', types: ['Feu'], hp: 120, set: { id: 'base1', name: 'Set de Base' } },
    { id: 'base1-46', localId: '46', name: 'Salamèche', category: 'Pokémon', types: ['Feu'], set: { id: 'base1', name: 'Set de Base' } },
    { id: 'sv1-181', localId: '181', name: 'Faiblo Ball', image: image('fr', 'sv1-181'), category: 'Dresseur' },
    { id: 'sv1-257', localId: '257', name: 'Énergie Lightning de base', image: image('fr', 'sv1-257'), category: 'Énergie' },
    { id: 'sv3-125', localId: '125', name: 'Dracaufeu-ex', image: image('fr', 'sv3-125'), category: 'Pokémon' }
  ],
  en: [
    { id: 'base1-4', localId: '4', name: 'Charizard', image: image('en', 'base1-4'), category: 'Pokemon', types: ['Fire'], set: { id: 'base1', name: 'Base Set' } },
    { id: 'base1-46', localId: '46', name: 'Charmander', image: image('en', 'base1-46'), category: 'Pokemon' },
    { id: 'ex1-1', localId: '1', name: 'Aggron', image: image('en', 'ex1-1'), category: 'Pokemon' }
  ],
  pt: [{ id: 'sv1-1', localId: '1', name: 'Pineco', image: image('pt', 'sv1-1'), category: 'Pokémon' }],
  'pt-br': [],
  // The catalogue of a set never printed outside Japan.
  ja: [{ id: 'SV1a-1', localId: '1', name: 'ピカチュウ', image: image('ja', 'SV1a-1'), category: 'Pokemon' }]
};

/** Answers as TCGdex does (accents count, an unknown card is a 404), and keeps what was asked. */
async function withTcgdex<T>(run: (asked: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const parsed = new URL(url);
    const [, , language = '', , id] = parsed.pathname.split('/');
    asked.push(`${language}${id ? `/${id}` : ''}${decodeURIComponent(parsed.search)}`);
    const cards = CARDS[language] || [];
    const reply = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
    if (id) {
      const card = cards.find(c => c.id === decodeURIComponent(id));
      return card ? reply(card) : reply({ status: 404 }, 404);
    }
    const name = parsed.searchParams.get('name')?.replace('like:', '').toLowerCase();
    const ids = parsed.searchParams.get('id')?.replace('eq:', '').split('|');
    return reply(cards
      .filter(c => (!name || c.name.toLowerCase().includes(name)) && (!ids || ids.includes(c.id)))
      .map(({ id: cardId, localId, name: cardName, image: picture }) => ({ id: cardId, localId, name: cardName, image: picture })));
  }) as unknown as typeof fetch;
  try {
    return await run(asked);
  } finally {
    globalThis.fetch = original;
  }
}

const titles = async (query: string, language?: string) =>
  (await new TcgdexProvider().search(query, { language } as any)).map(r => r.title);

describe('Pokémon cards in the reader\'s language', () => {
  it('finds a card by its French name, typed with or without its accents and dashes', async () => {
    await withTcgdex(async () => {
      assert.deepEqual(await titles('Dracaufeu', 'fr'), ['Dracaufeu', 'Dracaufeu-ex']);
      assert.deepEqual(await titles('salameche', 'fr'), ['Salamèche']);
      assert.deepEqual(await titles('SALAMÈCHE', 'fr'), ['Salamèche']);
      assert.deepEqual(await titles('dracaufeu ex', 'fr'), ['Dracaufeu-ex']);
    });
  });

  it('reads a language\'s catalogue once, however many searches follow', async () => {
    await withTcgdex(async asked => {
      const provider = new TcgdexProvider();
      await Promise.all([provider.search('Dracaufeu', { language: 'fr' } as any), provider.search('Faiblo', { language: 'fr' } as any)]);
      await provider.search('Dracaufeu', { language: 'fr' } as any);
      assert.deepEqual(asked, ['fr']);
    });
  });

  it('asks again after a catalogue that could not be read', async () => {
    await withTcgdex(async () => {
      const provider = new TcgdexProvider();
      const working = globalThis.fetch;
      globalThis.fetch = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
      await assert.rejects(provider.search('Dracaufeu', { language: 'fr' } as any));
      globalThis.fetch = working;
      assert.equal((await provider.search('Dracaufeu', { language: 'fr' } as any)).length, 2);
    });
  });

  it('searches in English while the list of its language cannot be read', async () => {
    await withTcgdex(async () => {
      const working = globalThis.fetch;
      globalThis.fetch = (async (url: string) => (new URL(url).pathname === '/v2/fr/cards'
        ? new Response('', { status: 503 })
        : working(url))) as unknown as typeof fetch;
      assert.deepEqual(await titles('Charizard', 'fr'), ['Charizard']);
    });
  });

  it('falls back on English for a card its language does not name', async () => {
    await withTcgdex(async () => {
      assert.deepEqual(await titles('Aggron', 'fr'), ['Aggron']);
      assert.deepEqual(await titles('Charizard', 'fr'), ['Charizard']);
    });
  });

  it('searches English as it always did', async () => {
    await withTcgdex(async asked => {
      assert.deepEqual(await titles('Charizard', 'en'), ['Charizard']);
      assert.deepEqual(await titles('Charizard'), ['Charizard']);
      // TCGdex has no Swedish.
      assert.deepEqual(await titles('Charizard', 'sv'), ['Charizard']);
      assert.equal(new Set(asked).size, 1);
      assert.match(asked[0]!, /^en\?name=like:Charizard&pagination:page=1/);
    });
  });

  it('goes from a regional language to the plain one', async () => {
    await withTcgdex(async () => {
      assert.deepEqual(await titles('Pineco', 'pt-BR'), ['Pineco']);
      assert.deepEqual(await titles('Salameche', 'fr-CA'), ['Salamèche']);
      assert.equal((await new TcgdexProvider().getDetails('sv1-1', { language: 'pt-BR' } as any)).title, 'Pineco');
    });
  });

  it('borrows the English picture where the translated card has none, in one request', async () => {
    await withTcgdex(async asked => {
      const found = await new TcgdexProvider().search('a', { language: 'fr' } as any);
      assert.equal(found.find(r => r.id === 'base1-46')!.cover_image, `${image('en', 'base1-46')}/high.webp`);
      assert.equal(found.find(r => r.id === 'base1-4')!.cover_image, `${image('fr', 'base1-4')}/high.webp`);
      assert.deepEqual(asked, ['fr', 'en?id=eq:base1-46']);
      const card: any = await new TcgdexProvider().getDetails('base1-46', { language: 'fr' } as any);
      assert.equal(card.title, 'Salamèche');
      assert.equal(card.cover_image, `${image('en', 'base1-46')}/high.webp`);
    });
  });

  it('fills a card in French, with the category in the form the plugin stores', async () => {
    await withTcgdex(async () => {
      const provider = new TcgdexProvider();
      const card: any = await provider.getDetails('base1-4', { language: 'fr' } as any);
      assert.equal(card.title, 'Dracaufeu');
      assert.equal(card.set_name, 'Set de Base');
      assert.deepEqual(card.types, ['Feu']);
      assert.equal(card.category, 'Pokemon');
      assert.equal((await provider.getDetails('sv1-181', { language: 'fr' } as any) as any).category, 'Trainer');
      assert.equal((await provider.getDetails('sv1-257', { language: 'fr' } as any) as any).category, 'Energy');
      assert.equal((await provider.getDetails('ex1-1', { language: 'fr' } as any)).title, 'Aggron');
    });
  });

  it('refreshes a card, title included, in the collection\'s language', async () => {
    await withTcgdex(async () => {
      const item = { pokemon_card_id: 'base1-4', title: 'Charizard', set_name: 'Base Set', category: 'Pokemon' };
      const req = (metadataLanguage: string) => ({ language: 'en', res: { locals: { settings: { metadataLanguage } } } });
      const patch = await pokemonPlugin.refreshItem!(item, req('fr'));
      assert.equal(patch.title, 'Dracaufeu');
      assert.equal(patch.set_name, 'Set de Base');
      assert.equal(patch.category, 'Pokemon');
      assert.deepEqual(patch.genres, ['Feu']);
      assert.equal((await pokemonPlugin.refreshItem!(item, req(''))).title, 'Charizard');
    });
  });

  it('leaves a title its owner wrote, even one never marked as kept, and marks it', async () => {
    await withTcgdex(async () => {
      const req = { language: 'fr', res: { locals: { settings: {} } } };
      const refresh = (item: any) => pokemonPlugin.refreshItem!({ pokemon_card_id: 'base1-4', ...item }, req);
      const own = await refresh({ title: 'Charizard 1st Edition', kept_fields: ['rarity'] });
      assert.equal('title' in own, false);
      assert.deepEqual(own.kept_fields, ['rarity', 'title']);
      assert.equal(own.set_name, 'Set de Base');
      // Once marked, the source's name is handed over for the edit form to offer.
      assert.equal((await refresh({ title: 'Charizard 1st Edition', kept_fields: ['title'] })).title, 'Dracaufeu');
      // A name from another language is the source's, not the owner's.
      const english = { language: 'en', res: { locals: { settings: {} } } };
      assert.equal((await pokemonPlugin.refreshItem!({ pokemon_card_id: 'base1-4', title: 'Dracaufeu' }, english)).title, 'Charizard');
    });
  });

  it('still prices a card that only exists in the reader\'s language', async () => {
    await withTcgdex(async asked => {
      assert.equal((await fetchTcgdexCard('SV1a-1', ['en', 'ja'])).name, 'ピカチュウ');
      assert.deepEqual(asked, ['en/SV1a-1', 'ja/SV1a-1']);
      await assert.rejects(fetchTcgdexCard('none-1', ['fr', 'en']), (err: any) => err.status === 404);
    });
  });
});
