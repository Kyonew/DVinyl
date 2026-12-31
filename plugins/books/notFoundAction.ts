import { NotFoundAction } from '../../core/types';
import { NotFoundActionError } from '../../core/helpers';
import { HardcoverProvider, HardcoverUpsertError, isValidIsbn, normalizeIsbn } from './hardcover';

// Attempts to add a missing book to Hardcover by ISBN, using Hardcover's `upsert_book` functionality.
export const hardcoverNotFoundAction: NotFoundAction = {
  id: 'hardcover-upsert-isbn',
  label: 'add.hardcover_upsert_btn',
  description: 'add.hardcover_upsert_hint',
  async available({ identifier, settings }) {
    return settings?.pluginSettings?.books?.hardcoverUpsert === true
      && isValidIsbn(identifier);
  },
  async handler({ identifier, t }) {
    const isbn = normalizeIsbn(identifier);
    if (!isValidIsbn(isbn)) throw new NotFoundActionError(t('add.hardcover_upsert_invalid'), 400);

    try {
      await new HardcoverProvider().upsertByIsbn(isbn);
    } catch (err) {
      if (err instanceof HardcoverUpsertError) {
        const key = err.status === 403 ? 'add.hardcover_upsert_permission'
          : err.status === 504 ? 'add.hardcover_upsert_timeout'
          : 'add.hardcover_upsert_not_added';
        throw new NotFoundActionError(t(key), err.status);
      }
      // The generic endpoint logs unexpected failures and keeps their details out of the response.
      throw err;
    }
  }
};
