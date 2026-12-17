import { buildSortTitle } from '../../core/helpers';
import { boxFor, GameBox } from './caseSizes';

/**
 * A game drawn as a 3D box (#272). ScreenScraper keeps, for most boxed games, the whole
 * print of the box laid flat: the back, the spine and the front side by side, left to
 * right. Cut into faces, that one picture makes the still box of the grids, the box the
 * detail page turns, and the spine of the furniture view, so the three always agree.
 *
 * Everything here is pure: what to store, and what to draw from what was stored.
 */

export interface Box3dGeometry {
  // The print, in its own pixels.
  width: number;
  height: number;
  // The front, at the right end of the print, and the spine just left of it. The back is
  // the front's width again, ending where the spine starts.
  front: number;
  spine: number;
}

export type Box3dView =
  // `small`: the same print, narrower, for the grids and the furniture.
  | { mode: 'texture'; url: string; small?: string; geometry: Box3dGeometry }
  | { mode: 'render'; url: string }
  | { mode: 'generated'; url: string; title: string }
  | { mode: 'flat' };

// How far the back may stray from the front's width before the print is taken for one
// that does not fold into a box: a jewel case's insert carries its flaps, and cutting
// it at the front's width would put the edge of the front in the wrong place.
const BACK_TOLERANCE = 0.15;

const GEOMETRY_KEYS = ['width', 'height', 'front', 'spine'] as const;

export function formatGeometry(g: Box3dGeometry): string {
  return GEOMETRY_KEYS.map(key => `${key}=${g[key]}`).join(',');
}

export function parseGeometry(text: unknown): Box3dGeometry | null {
  if (typeof text !== 'string' || !text) return null;
  const values: Record<string, number> = {};
  for (const pair of text.split(',')) {
    const [key, value] = pair.split('=');
    if (key) values[key.trim()] = Number(value);
  }
  const g = {} as Box3dGeometry;
  for (const key of GEOMETRY_KEYS) {
    const n = values[key];
    if (!Number.isInteger(n) || n! <= 0) return null;
    g[key] = n!;
  }
  return g.front + g.spine < g.width ? g : null;
}

type Size = { w: number; h: number };

/**
 * The faces of the box, from the print and the separate pictures of its front and spine,
 * which say how wide each is. Null when the print does not fold into a box.
 */
export function foldGeometry(texture: Size, front: Size, side: Size): Box3dGeometry | null {
  if (![texture, front, side].every(s => s && s.w > 0 && s.h > 0)) return null;
  const frontWidth = Math.round(front.w / front.h * texture.h);
  const spineWidth = Math.round(side.w / side.h * texture.h);
  const back = texture.w - frontWidth - spineWidth;
  if (frontWidth <= 0 || spineWidth <= 0 || back < 0) return null;
  if (Math.abs(back - frontWidth) / frontWidth > BACK_TOLERANCE) return null;
  return { width: texture.w, height: texture.h, front: frontWidth, spine: spineWidth };
}

/** Width and height read from a PNG or JPEG header, or null for anything else. */
export function imageDimensions(buffer: Buffer): Size | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // PNG: the signature, then the IHDR chunk, width and height first.
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.toString('ascii', 12, 16) === 'IHDR') {
    return { w: buffer.readUInt32BE(16), h: buffer.readUInt32BE(20) };
  }
  // JPEG: walk the segments to the first start-of-frame, which holds height then width.
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 <= buffer.length) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    const length = buffer.readUInt16BE(at + 2);
    // SOF0 to SOF15, except DHT (c4), JPG (c8) and DAC (cc), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { w: buffer.readUInt16BE(at + 7), h: buffer.readUInt16BE(at + 5) };
    }
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

// How far apart two releases of the same title may be and still be the same game.
const EXACT_YEAR_SLACK = 2;

const NO_COVER = new Set(['', '/ressources/logo.png']);

function usableCover(item: any): string {
  const cover = typeof item?.cover_image === 'string' ? item.cover_image.trim() : '';
  return NO_COVER.has(cover) ? '' : cover;
}

/** What to draw for an item: its print, a ready-made render, a box built on its cover, or nothing new. */
export function box3dView(item: any, enabled: boolean): Box3dView {
  if (!enabled || !item) return { mode: 'flat' };
  if (item.item_kind === 'accessory' || String(item.format || '').toLowerCase() === 'digital') return { mode: 'flat' };
  const source = String(item.box3d_source || '');
  if (source === 'none') return { mode: 'flat' };

  const texture = typeof item.box3d_texture === 'string' ? item.box3d_texture.trim() : '';
  if (source === 'texture' && texture) {
    const geometry = parseGeometry(item.box3d_geometry);
    const small = typeof item.box3d_thumb === 'string' ? item.box3d_thumb.trim() : '';
    if (geometry) return small ? { mode: 'texture', url: texture, small, geometry } : { mode: 'texture', url: texture, geometry };
  }
  if (source === 'render' && texture) return { mode: 'render', url: texture };
  // A console is not shaped like a game case: without its own box, its picture is the truth.
  if (item.item_kind === 'console') return { mode: 'flat' };

  const cover = usableCover(item);
  return cover ? { mode: 'generated', url: cover, title: String(item.title || '') } : { mode: 'flat' };
}

/** The view with the real box it is drawn as. A ready-made render already has its shape. */
export function withBox(item: any, view: Box3dView): Box3dView & { box?: GameBox } {
  if (view.mode === 'texture') return { ...view, box: boxFor(item, view.geometry) };
  return view.mode === 'generated' ? { ...view, box: boxFor(item) } : view;
}

/**
 * The ScreenScraper game a title designates among its search results. The same title
 * exactly wins, the closest release year breaking a tie (the 1994 Sonic 3 over the 2024
 * promotional cartridge of the same name), unless even the closest is years off. Failing that, a longer title that starts with
 * the one wanted, released within a year of it ("Streets of Rage (Bare Knuckle)").
 */
export function pickMatch(
  results: { id: number; title: string; year?: number }[],
  title: string,
  year?: number
): number | null {
  // Punctuation and the spaces around it set aside: ScreenScraper writes French
  // typography ("Grand Theft Auto : Vice City") where the item has "Grand Theft Auto: Vice City".
  const key = (value: string) => buildSortTitle(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const wanted = key(title);
  if (!wanted || !Array.isArray(results)) return null;
  const distance = (r: { year?: number }) => (year && r.year ? Math.abs(r.year - year) : Number.MAX_SAFE_INTEGER);

  const exact = results.filter(r => key(r.title) === wanted);
  if (exact.length) {
    const closest = [...exact].sort((a, b) => distance(a) - distance(b))[0]!;
    // Same name, another game: a remake, or a promotional cartridge decades later. Two
    // years leave room for a release that reached Europe after the rest of the world.
    const known = year && closest.year;
    return !known || distance(closest) <= EXACT_YEAR_SLACK ? closest.id : null;
  }

  if (!year) return null;
  const close = results.find(r => distance(r) <= 1 && key(r.title).startsWith(wanted));
  return close ? close.id : null;
}
