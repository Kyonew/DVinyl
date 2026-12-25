import crypto from 'node:crypto';

/**
 * The go-ahead for the quick-add buttons of a list (a console's games): a confirm page
 * opened by one of them saves itself, as a scan's does. Saving with nobody clicking has to
 * take more than a URL, or any other site could send a signed-in user to such a link and
 * add an item in their name; so the list page leaves a token in the session and puts it in
 * its buttons. Unlike the scan's, it is not used up: a list adds one game after another.
 */
const QUICK_ADD_TTL_MS = 30 * 60 * 1000;

export type QuickAddChoice = 'collection' | 'wishlist';

export function issueQuickAddToken(session: any, now = Date.now()): string {
  const current = session?.quickAdd;
  if (current && typeof current.token === 'string' && now <= current.expires) return current.token;
  const token = crypto.randomBytes(16).toString('hex');
  if (session) session.quickAdd = { token, expires: now + QUICK_ADD_TTL_MS };
  return token;
}

export function quickAddAllowed(session: any, token: unknown, now = Date.now()): boolean {
  const current = session?.quickAdd;
  if (!current || typeof token !== 'string') return false;
  // Measured in bytes: that is what timingSafeEqual wants equal, and it throws otherwise.
  const given = Buffer.from(token);
  const issued = Buffer.from(String(current.token));
  return now <= current.expires && given.length === issued.length && crypto.timingSafeEqual(given, issued);
}

/** Which add a confirm page is to make by itself, if any: only one opened from a list. */
export function quickAddChoice(session: any, query: Record<string, unknown>, listReturn: string, now = Date.now()): QuickAddChoice | null {
  const choice = query.quick;
  if (choice !== 'collection' && choice !== 'wishlist') return null;
  if (!listReturn || !quickAddAllowed(session, query.qt, now)) return null;
  return choice;
}
