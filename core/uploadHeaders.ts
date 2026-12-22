import path from 'path';

const PUBLIC_DIR = path.join(__dirname, '../public');
// The folders shipped with the app. Anything else counts as uploaded, rather than looking
// for "uploads": a file system that ignores case also answers to "UPLOADS".
const APP_FOLDERS = new Set(['ressources', 'styles', 'vendor']);
// Wider than what is stored today: older versions kept the extension the file came with.
const PICTURE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.gif', '.webp']);

/**
 * The headers of a static file. An uploaded file that is not named as a picture (one left
 * by an older version) is downloaded, never opened as a page of the app.
 */
export function staticFileHeaders(filePath: string): Record<string, string> {
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
  const uploaded = !APP_FOLDERS.has(path.relative(PUBLIC_DIR, filePath).split(path.sep)[0]!);
  if (uploaded && !PICTURE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Disposition'] = 'attachment';
  }
  return headers;
}
