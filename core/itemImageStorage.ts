import crypto from 'crypto';
import path from 'path';
import { promises as fs } from 'fs';
import { db } from './db';
import { Filter, isIn, or } from './db/query';
import { BASE_URL } from '../config/constants';

export const ITEM_IMAGES_URL_PREFIX = '/uploads/items/';
export const ITEM_IMAGES_DIR = path.join(__dirname, '../public/uploads/items');
export const MAX_ITEM_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
export const STALE_ITEM_IMAGE_GRACE_MS = 24 * 60 * 60 * 1000;
export const ITEM_IMAGE_SWEEP_INTERVAL_MS = 12 * 60 * 60 * 1000;

// JPEG was the only format until images could be kept in WebP and downloaded from
// elsewhere as they come (#136). A file is named after what its bytes are, never after
// what a client or a remote server claimed.
export const MANAGED_IMAGE_EXTENSIONS = ['jpg', 'png', 'webp', 'gif'] as const;
export type ManagedImageExtension = typeof MANAGED_IMAGE_EXTENSIONS[number];
export const MANAGED_IMAGE_FILENAME = /^item-[0-9a-f-]{36}\.(?:jpg|png|webp|gif)$/i;
const MANAGED_ITEM_IMAGE = /^\/uploads\/items\/(item-[0-9a-f-]{36}\.(?:jpg|png|webp|gif))$/i;

export function isJpegBuffer(buffer: Buffer): boolean {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

/** The extension the bytes call for, or null when they are none of the stored formats. */
export function imageExtensionOf(buffer: Buffer): ManagedImageExtension | null {
  if (isJpegBuffer(buffer)) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.toString('ascii', 0, 6))) return 'gif';
  return null;
}

export function managedItemImageFile(image: unknown): string | null {
  if (typeof image !== 'string') return null;
  const match = MANAGED_ITEM_IMAGE.exec(image.trim());
  const filename = match?.[1];
  return filename ? path.join(ITEM_IMAGES_DIR, filename) : null;
}

/** Resolves a portable stored path to the URL exposed by this deployment. */
export function itemImageUrl(image: unknown): string {
  if (typeof image !== 'string') return '';
  const value = image.trim();
  const deploymentBaseUrl = BASE_URL.replace(/\/+$/, '');
  return managedItemImageFile(value) ? `${deploymentBaseUrl}${value}` : value;
}

// Where an item holds a picture of its own: what the sweeps ask the store for, and what
// the backup archive rewrites. `images` is a list; every other field holds one path. A
// plugin adds its own by marking a stored field `image` (core/registry.ts remembers them).
const BASE_IMAGE_FIELDS = ['cover_image', 'user_image', 'images'];
const pluginImageFields = new Map<string, string[]>();

export function rememberImageFields(kind: string, fields: string[]): void {
  if (fields.length > 0) pluginImageFields.set(kind, fields);
  else pluginImageFields.delete(kind);
}

export function forgetImageFields(kind: string): void {
  pluginImageFields.delete(kind);
}

/** Every field an item may hold one of its pictures in, whatever its type. */
export function itemImageFields(): string[] {
  return [...new Set([...BASE_IMAGE_FIELDS, ...[...pluginImageFields.values()].flat()])];
}

export function managedItemImagesFrom(item: any): string[] {
  const values = itemImageFields().flatMap(field => (Array.isArray(item?.[field]) ? item[field] : [item?.[field]]));
  return [...new Set(values.filter(value => managedItemImageFile(value)) as string[])];
}

export async function storeItemImage(buffer: Buffer): Promise<string> {
  const extension = imageExtensionOf(buffer);
  if (!extension) throw new Error('invalid_image');
  if (buffer.length > MAX_ITEM_IMAGE_UPLOAD_BYTES) throw new Error('image_too_large');

  await fs.mkdir(ITEM_IMAGES_DIR, { recursive: true });
  const filename = `item-${crypto.randomUUID()}.${extension}`;
  await fs.writeFile(path.join(ITEM_IMAGES_DIR, filename), buffer, { flag: 'wx' });
  return `${ITEM_IMAGES_URL_PREFIX}${filename}`;
}

/** Collects managed file paths before a destructive query removes their item documents. */
export async function managedItemImagesForQuery(filter: Filter): Promise<string[]> {
  const items = await db.items.find(filter, { fields: itemImageFields() });
  return [...new Set(items.flatMap(managedItemImagesFrom))];
}

/**
 * Deletes only files no longer referenced by any item or collection info page. The
 * database check makes this safe for restored backups or manually duplicated paths
 * shared by several documents.
 */
export async function deleteUnusedManagedItemImages(candidates: unknown[]): Promise<number> {
  const managed = [...new Set(candidates.filter(value => managedItemImageFile(value)) as string[])];
  if (managed.length === 0) return 0;

  const referencedItems = await db.items.find(
    or(...itemImageFields().map(field => isIn(field, managed))),
    { fields: itemImageFields() }
  );
  const referenced = new Set(referencedItems.flatMap(managedItemImagesFrom));

  // Uploads are one pool, and an item is not their only reader: a collection info page
  // (core/collectionInfo.ts) points at the same files, and the periodic sweep below
  // would carry them off within a day if they looked unused here.
  const referencedCollections = await db.collections.find(isIn('info.images', managed), { fields: ['info.images'] });
  for (const collection of referencedCollections) {
    for (const image of (collection as any).info?.images || []) {
      if (typeof image === 'string') referenced.add(image);
    }
  }
  // So does a collection's ambience (core/ambience.ts): its background picture and logo.
  const referencedSettings = await db.settings.find(
    or(isIn('ambience.image', managed), isIn('ambience.logo', managed)),
    { fields: ['ambience'] }
  );
  for (const settings of referencedSettings) {
    const ambience = (settings as any).ambience || {};
    for (const image of [ambience.image, ambience.logo]) {
      if (typeof image === 'string') referenced.add(image);
    }
  }

  let deleted = 0;
  for (const image of managed) {
    if (referenced.has(image)) continue;
    const file = managedItemImageFile(image);
    if (!file) continue;
    try {
      await fs.unlink(file);
      deleted += 1;
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return deleted;
}

/** Removes abandoned uploads after a grace period, while preserving every DB reference. */
export async function cleanupStaleItemImageUploads(
  olderThanMs = STALE_ITEM_IMAGE_GRACE_MS
): Promise<number> {
  await fs.mkdir(ITEM_IMAGES_DIR, { recursive: true });
  const entries = await fs.readdir(ITEM_IMAGES_DIR, { withFileTypes: true });
  const cutoff = Date.now() - olderThanMs;
  const candidates: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const image = `${ITEM_IMAGES_URL_PREFIX}${entry.name}`;
    const file = managedItemImageFile(image);
    if (!file) continue;
    const stat = await fs.stat(file);
    if (stat.mtimeMs < cutoff) candidates.push(image);
  }

  return deleteUnusedManagedItemImages(candidates);
}
