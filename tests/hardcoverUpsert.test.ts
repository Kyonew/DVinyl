import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { HardcoverProvider, HardcoverUpsertError, isValidIsbn } from '../plugins/books/hardcover';
import { hardcoverNotFoundAction } from '../plugins/books/notFoundAction';
import { booksPlugin } from '../plugins/books/index';
import { NotFoundActionError } from '../core/helpers';
import { NotFoundActionContext } from '../core/types';

const ISBN = '9781784724290';
const isUpsertError = (status: number) => (err: any) => err instanceof HardcoverUpsertError && err.status === status;
const realFetch = globalThis.fetch;
const realApiKey = process.env.HARDCOVER_API_KEY;

beforeEach(() => { process.env.HARDCOVER_API_KEY = 'secret-key'; });
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realApiKey === undefined) delete process.env.HARDCOVER_API_KEY;
  else process.env.HARDCOVER_API_KEY = realApiKey;
});

function mockGraphql(respond: any): { bodies: any[]; headers: Headers[] } {
  const bodies: any[] = [];
  const headers: Headers[] = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    headers.push(new Headers(init.headers));
    const response = typeof respond === 'function' ? respond(body) : respond;
    return new Response(JSON.stringify(response), { status: 200 });
  }) as any;
  return { bodies, headers };
}

const actionContext = (identifier = ISBN): NotFoundActionContext => ({
  identifier,
  settings: { pluginSettings: { books: { hardcoverUpsert: true } } },
  req: {},
  t: (key: string) => key
});

const runAction = (ctx = actionContext(), params: Record<string, any> = {}) =>
  Promise.resolve(hardcoverNotFoundAction.handler(ctx, params));

test('isValidIsbn verifies ISBN-10 and ISBN-13 check digits', () => {
  assert.equal(isValidIsbn('978-1-78472-429-0'), true);
  assert.equal(isValidIsbn('0-8044-2957-X'), true);
  assert.equal(isValidIsbn('080442957x'), true);
  assert.equal(isValidIsbn('9781784724291'), false);
  assert.equal(isValidIsbn('0804429571'), false);
  assert.equal(isValidIsbn('not-an-isbn'), false);
});

test('upsertByIsbn calls upsert_book with the normalized ISBN and platform 8', async () => {
  const mock = mockGraphql({ data: { upsert_book: { id: 1234, edition_id: 5678 } } });
  const result = await new HardcoverProvider().upsertByIsbn('978-1-78472-429-0');

  assert.equal(mock.bodies.length, 1);
  assert.match(mock.bodies[0].query, /upsert_book\(book: \{ external_id: \$isbn, platform_id: 8 \}\)/);
  assert.deepEqual(mock.bodies[0].variables, { isbn: ISBN });
  assert.equal(mock.headers[0]!.get('authorization'), 'Bearer secret-key');
  assert.deepEqual(result, { id: 1234, edition_id: 5678 });
});

test('upsertByIsbn polls book_import_statuses when the mutation answers fetching', async () => {
  const responses = [
    { data: { upsert_book: { id: null, edition_id: null, status: 'fetching', errors: null } } },
    { data: { book_import_statuses: [{ platform_id: 8, external_id: ISBN, status: 'fetching', book_id: null, edition_id: null, error: null }] } },
    { data: { book_import_statuses: [{ platform_id: 8, external_id: ISBN, status: 'created', book_id: 1234, edition_id: 5678, error: null }] } }
  ];
  const mock = mockGraphql(() => responses.shift());
  const result = await new HardcoverProvider().upsertByIsbn(ISBN, { pollIntervalMs: 1, timeoutMs: 1000 });

  assert.deepEqual(result, { id: 1234, edition_id: 5678 });
  assert.equal(mock.bodies.length, 3);
  assert.match(mock.bodies[1].query, /book_import_statuses/);
  assert.deepEqual(mock.bodies[1].variables, { entries: [{ platform_id: 8, external_id: ISBN }] });
});

test('upsertByIsbn reports a failed polled import as cannot-add', async () => {
  const responses = [
    { data: { upsert_book: { id: null, edition_id: null, status: 'fetching', errors: null } } },
    { data: { book_import_statuses: [{ platform_id: 8, external_id: ISBN, status: 'not_found', book_id: null, edition_id: null, error: 'not found upstream' }] } }
  ];
  mockGraphql(() => responses.shift());

  await assert.rejects(
    () => new HardcoverProvider().upsertByIsbn(ISBN, { pollIntervalMs: 1, timeoutMs: 1000 }),
    isUpsertError(422)
  );
});

test('upsertByIsbn times out when the import stays fetching', async () => {
  let calls = 0;
  mockGraphql(() => {
    calls++;
    if (calls === 1) {
      return { data: { upsert_book: { id: null, edition_id: null, status: 'fetching', errors: null } } };
    }
    return { data: { book_import_statuses: [{ platform_id: 8, external_id: ISBN, status: 'fetching' }] } };
  });

  await assert.rejects(
    () => new HardcoverProvider().upsertByIsbn(ISBN, { pollIntervalMs: 1, timeoutMs: 15 }),
    isUpsertError(504)
  );
});

test('upsertByIsbn aborts a stalled request at the import deadline', async () => {
  globalThis.fetch = ((_url: any, init: RequestInit) => new Promise((_resolve, reject) => {
    const signal = init.signal!;
    signal.addEventListener('abort', () => reject(signal.reason));
  })) as any;

  await assert.rejects(
    () => new HardcoverProvider().upsertByIsbn(ISBN, { timeoutMs: 5 }),
    isUpsertError(504)
  );
});

test('upsertByIsbn rejects malformed ISBNs and invalid check digits before calling Hardcover', async () => {
  const mock = mockGraphql({ data: {} });
  for (const isbn of ['not-an-isbn', '9781784724291', '0804429571']) {
    await assert.rejects(() => new HardcoverProvider().upsertByIsbn(isbn), /Invalid ISBN/);
  }
  assert.equal(mock.bodies.length, 0);
});

test('a missing write:catalog permission is surfaced as a 403 upsert error', async () => {
  process.env.HARDCOVER_API_KEY = 'read-only-key';
  mockGraphql({
    errors: [{ message: "field 'upsert_book' not found in type: 'mutation_root'", extensions: { code: 'validation-failed' } }]
  });

  await assert.rejects(() => new HardcoverProvider().upsertByIsbn(ISBN), isUpsertError(403));
});

test('other GraphQL failures stay ordinary errors', async () => {
  mockGraphql({ errors: [{ message: 'database unavailable' }] });
  await assert.rejects(
    () => new HardcoverProvider().upsertByIsbn(ISBN),
    (err: any) => err instanceof Error && !(err instanceof HardcoverUpsertError) && /database unavailable/.test(err.message)
  );
});

test('an upsert that returns no book is reported as cannot-add', async () => {
  mockGraphql({ data: { upsert_book: null } });
  await assert.rejects(() => new HardcoverProvider().upsertByIsbn(ISBN), isUpsertError(422));
});

test('the not-found action maps an unknown book to a 422 response', async () => {
  mockGraphql({ data: { upsert_book: null } });
  await assert.rejects(
    () => runAction(),
    (err: any) => err instanceof NotFoundActionError && err.status === 422 && err.message === 'add.hardcover_upsert_not_added'
  );
});

test('the Hardcover source declares the not-found action', () => {
  const source = booksPlugin.sources?.find(s => s.id === 'hardcover');
  assert.equal(source?.notFoundAction, hardcoverNotFoundAction);
  assert.deepEqual(source?.requiredEnvKeys, ['HARDCOVER_API_KEY']);
  assert.equal(booksPlugin.sources?.find(s => s.id === 'openlibrary')?.notFoundAction, undefined);
});

test('the not-found action is available only for a valid ISBN with the collection setting on', async () => {
  const base = actionContext();
  assert.equal(await hardcoverNotFoundAction.available!(base), true);
  assert.equal(await hardcoverNotFoundAction.available!({ ...base, identifier: 'not-an-isbn' }), false);
  assert.equal(await hardcoverNotFoundAction.available!({ ...base, identifier: '9781784724291' }), false);
  assert.equal(await hardcoverNotFoundAction.available!({ ...base, settings: { pluginSettings: { books: { hardcoverUpsert: false } } } }), false);
});

test('the not-found action rejects an invalid check digit without calling Hardcover', async () => {
  const mock = mockGraphql({ data: {} });
  await assert.rejects(
    () => runAction(actionContext('9781784724291')),
    (err: any) => err instanceof NotFoundActionError && err.status === 400 && err.message === 'add.hardcover_upsert_invalid'
  );
  assert.equal(mock.bodies.length, 0);
});

test('the not-found action uses only the missed identifier and leaves requery to the endpoint', async () => {
  const mock = mockGraphql({ data: { upsert_book: { id: 1, edition_id: 2 } } });
  const result = await runAction(actionContext(), { isbn: '9780306406157' });

  assert.equal(result, undefined);
  assert.deepEqual(mock.bodies[0].variables, { isbn: ISBN });
});

test('the not-found action reports permission errors cleanly', async () => {
  mockGraphql({ errors: [{ message: 'permission denied' }] });
  await assert.rejects(
    () => runAction(),
    (err: any) => err instanceof NotFoundActionError && err.status === 403 && err.message === 'add.hardcover_upsert_permission'
  );
});

test('the not-found action leaves unexpected errors to the generic endpoint', async () => {
  mockGraphql({ errors: [{ message: 'database unavailable' }] });
  await assert.rejects(
    () => runAction(),
    (err: any) => err instanceof Error && !(err instanceof NotFoundActionError) && err.message === 'database unavailable'
  );
});

test('permission detection recognizes authorization wording and codes', async () => {
  for (const errors of [
    [{ message: 'permission denied for table books' }],
    [{ message: 'nope', extensions: { code: 'forbidden' } }]
  ]) {
    mockGraphql({ errors });
    await assert.rejects(() => new HardcoverProvider().upsertByIsbn(ISBN), isUpsertError(403));
  }
  mockGraphql({ errors: [{ message: 'unknown variable' }] });
  await assert.rejects(
    () => new HardcoverProvider().upsertByIsbn(ISBN),
    (err: any) => !(err instanceof HardcoverUpsertError)
  );
});
