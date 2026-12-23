import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueQuickAddToken, quickAddAllowed, quickAddChoice } from '../core/quickAdd';

test('a quick add from a list needs the go-ahead the list page gave this session', () => {
  const session: any = {};
  const token = issueQuickAddToken(session, 1_000);
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.equal(issueQuickAddToken(session, 2_000), token, 'one go-ahead for every button of the page and the next');
  assert.equal(quickAddAllowed(session, token, 3_000), true);
  assert.equal(quickAddAllowed(session, token, 3_000), true, 'not used up: a list adds one game after the other');
  assert.equal(quickAddAllowed(session, 'f'.repeat(32), 3_000), false);
  assert.equal(quickAddAllowed(session, undefined, 3_000), false);
  assert.equal(quickAddAllowed(session, '\u00e9'.repeat(32), 3_000), false, 'as many characters, but more bytes');
  assert.equal(quickAddAllowed(session, '\u00e9'.repeat(16), 3_000), false, 'as many bytes, but fewer characters');
  assert.equal(quickAddAllowed({}, token, 3_000), false, 'another session');
  assert.equal(quickAddAllowed(session, token, 1_000 + 31 * 60 * 1000), false, 'stale after half an hour');
  assert.notEqual(issueQuickAddToken(session, 1_000 + 31 * 60 * 1000), token, 'a stale one is replaced');
});

test('a quick add is to the collection or the wishlist, and only from a list, with the go-ahead', () => {
  const session: any = {};
  const token = issueQuickAddToken(session, 0);
  assert.equal(quickAddChoice(session, { quick: 'collection', qt: token }, '/browse-games?platform=29', 10), 'collection');
  assert.equal(quickAddChoice(session, { quick: 'wishlist', qt: token }, '/browse-games?platform=29', 10), 'wishlist');
  assert.equal(quickAddChoice(session, { quick: 'wishlist', qt: token }, '', 10), null, 'nowhere to come back to');
  assert.equal(quickAddChoice(session, { quick: 'trash', qt: token }, '/browse-games', 10), null);
  assert.equal(quickAddChoice(session, { quick: 'collection', qt: 'nope' }, '/browse-games', 10), null);
});
