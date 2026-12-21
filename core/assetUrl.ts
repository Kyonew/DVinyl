import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The address of a file of public/ with a fingerprint of its content (`?v=…`). The service
 * worker serves /styles/ from its cache, keyed only by the app version: a stylesheet
 * changed without a version bump would otherwise stay old on every phone that saw it.
 * Each file is read once; a file that cannot be read keeps its plain address.
 */
export function assetUrlIn(root: string): (asset: string) => string {
  const known = new Map<string, string>();
  const base = path.resolve(root);
  return asset => {
    const cached = known.get(asset);
    if (cached) return cached;
    const file = path.resolve(base, '.' + asset);
    let url = asset;
    if (file.startsWith(base + path.sep)) {
      try {
        const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
        url = `${asset}?v=${hash}`;
      } catch {
        // Missing: the plain address, as before.
      }
    }
    known.set(asset, url);
    return url;
  };
}

export const assetUrl = assetUrlIn(path.join(__dirname, '..', 'public'));

/**
 * An address as a CSS `url('...')`, for a picture drawn as a background. An address is
 * whatever its owner typed: what could close the url early is percent-encoded, which the
 * server it leads to reads the same. encodeURIComponent() alone would not do, as it leaves
 * quotes and brackets as they are. The result still has to be escaped for the HTML it goes in.
 */
export function cssUrl(address: unknown): string {
  const safe = String(address ?? '').replace(/['"\\()\s]/g, c =>
    (c.charCodeAt(0) < 128 ? `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}` : encodeURIComponent(c)));
  return `url('${safe}')`;
}
