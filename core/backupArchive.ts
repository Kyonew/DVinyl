import crypto from 'crypto';
import path from 'path';
import { promises as fs } from 'fs';
import type { Response } from 'express';
import { ZipFile as OutputZipFile } from 'yazl';
import { Entry, openPromise, ZipFile as InputZipFile } from 'yauzl';
import type { Readable, Writable } from 'stream';
import {
  deleteUnusedManagedItemImages,
  imageExtensionOf,
  isJpegBuffer,
  managedItemImageFile,
  managedItemImagesFrom,
  storeItemImage,
  ITEM_IMAGE_FIELDS
} from './itemImageStorage';
import { eachRecord, jsonStream, Records, StreamedDocument } from './jsonStream';

export const MAX_BACKUP_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_BACKUP_JSON_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVED_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BACKUP_UNCOMPRESSED_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 500_001;
const ARCHIVE_IMAGE = /^images\/(item-[0-9a-f-]{36}\.(?:jpg|png|webp|gif))$/i;

interface ImportedBackupArchive {
  data: any;
  importedImages: string[];
}

/**
 * The info pages a dump carries: one on a collection dump, one per collection on an
 * instance dump. Their pictures live in the same upload folder as the items' and have
 * to travel in the archive the same way, or a restore brings back a page whose images
 * are all missing.
 */
function backupInfoPages(data: any): any[] {
  const pages: any[] = [];
  if (data?.info && typeof data.info === 'object') pages.push(data.info);
  if (Array.isArray(data?.collections)) {
    for (const collection of data.collections) {
      if (collection?.info && typeof collection.info === 'object') pages.push(collection.info);
    }
  }
  return pages;
}

function infoPageImages(data: any): string[] {
  return backupInfoPages(data)
    .flatMap((page: any) => (Array.isArray(page.images) ? page.images : []))
    .filter((image: unknown): image is string => typeof image === 'string' && image.length > 0);
}

/**
 * The ambiences a dump carries (core/ambience.ts), one per Settings document: their
 * background picture and logo are uploads of the same folder too.
 */
function backupAmbiences(data: any): any[] {
  const settings = Array.isArray(data?.settings) ? data.settings : (data?.settings ? [data.settings] : []);
  return settings
    .map((doc: any) => doc?.ambience)
    .filter((ambience: any) => ambience && typeof ambience === 'object');
}

function ambienceImageValues(data: any): string[] {
  return backupAmbiences(data)
    .flatMap((ambience: any) => [ambience.image, ambience.logo])
    .filter((image: unknown): image is string => typeof image === 'string' && image.length > 0);
}

function backupImages(data: any): string[] {
  const albums = Array.isArray(data?.albums) ? data.albums : [];
  const images: string[] = albums.flatMap((album: any) => managedItemImagesFrom(album));
  const infoImages = infoPageImages(data).filter(image => managedItemImageFile(image));
  const ambienceImages = ambienceImageValues(data).filter(image => managedItemImageFile(image));
  return [...new Set<string>([...images, ...infoImages, ...ambienceImages])];
}

function backupImageValues(data: any): string[] {
  const albums = Array.isArray(data?.albums) ? data.albums : [];
  return albums.flatMap((album: any) => ITEM_IMAGE_FIELDS.flatMap(field =>
    Array.isArray(album?.[field]) ? album[field] : [album?.[field]])).filter((image: unknown): image is string => typeof image === 'string' && image.length > 0)
    .concat(infoPageImages(data), ambienceImageValues(data));
}

function cloneForArchive(data: any): any {
  // The archive is JSON by definition. Cloning through JSON also gives ObjectIds and dates
  // exactly the representation they have always had in the historical .json export.
  return JSON.parse(JSON.stringify(data));
}

function legacyInlineJpeg(image: string): Buffer | null {
  const match = /^data:image\/jpeg;base64,([a-z0-9+/=\r\n]+)$/i.exec(image);
  if (!match) return null;
  const buffer = Buffer.from(match[1]!.replace(/\s/g, ''), 'base64');
  return buffer.length <= MAX_ARCHIVED_IMAGE_BYTES && isJpegBuffer(buffer) ? buffer : null;
}

function rewriteBackupImages(data: any, replacements: Map<string, string>): void {
  if (replacements.size === 0) return;
  const replace = (value: unknown) => typeof value === 'string'
    ? (replacements.get(value) || value)
    : value;

  for (const album of (Array.isArray(data?.albums) ? data.albums : [])) {
    for (const field of ITEM_IMAGE_FIELDS) {
      if (Array.isArray(album[field])) album[field] = album[field].map(replace);
      else if (field in album) album[field] = replace(album[field]);
    }
    // Which copy came from which address, by file: it follows the file to its new name.
    if (Array.isArray(album.image_origins)) {
      album.image_origins = album.image_origins.map((origin: any) =>
        origin && typeof origin === 'object' ? { ...origin, file: replace(origin.file) } : origin);
    }
  }

  for (const page of backupInfoPages(data)) {
    if (Array.isArray(page.images)) page.images = page.images.map(replace);
  }
  for (const ambience of backupAmbiences(data)) {
    ambience.image = replace(ambience.image);
    ambience.logo = replace(ambience.logo);
  }
}

async function readEntryBuffer(zip: InputZipFile, entry: Entry, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = await zip.openReadStreamPromise(entry);

  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new Error('backup_entry_too_large');
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total);
}

/**
 * Streams a portable backup containing the historical JSON plus referenced local files.
 *
 * `data.albums` may be given as a way to go through the items (see Records) rather than
 * the items themselves: they are then read twice, once to find the images to pack and
 * once to write them out, and never held all at once. Everything else in `data` is small.
 */
export async function sendBackupArchive(
  res: Response,
  data: StreamedDocument,
  fileName: string
): Promise<void> {
  await writeBackupArchive(res, data, () => {
    res.setHeader('Content-disposition', `attachment; filename=${fileName}`);
    res.setHeader('Content-type', 'application/zip');
  });
}

/**
 * The same archive onto any stream. `onReady` runs once the images are known and just
 * before the first byte, the last moment a download can still answer with an error.
 */
export async function writeBackupArchive(
  output: Writable,
  data: StreamedDocument,
  onReady?: () => void
): Promise<void> {
  const albums: Records = Array.isArray(data.albums) || typeof data.albums === 'function' ? data.albums as Records : [];
  // The document as the archive writes it, keys in the same order. The items stand in as
  // an empty list while the images are looked for.
  const archivedData: any = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === 'albums') archivedData.albums = [];
    else if (value !== undefined) archivedData[key] = cloneForArchive(value);
  }

  // The images the items point at, in the order a list of them would give.
  const albumImages = new Set<string>();
  const albumImageValues = new Set<string>();
  for await (const album of eachRecord(albums)) {
    for (const image of managedItemImagesFrom(album)) albumImages.add(image);
    for (const image of backupImageValues({ albums: [album] })) albumImageValues.add(image);
  }
  const managedImages = [...new Set<string>([...albumImages, ...backupImages(archivedData)])];
  const imageValues = [...new Set<string>([...albumImageValues, ...backupImageValues(archivedData)])];

  const available: Array<{ image: string; file: string; filename: string }> = [];
  const inline: Array<{ image: string; buffer: Buffer; filename: string }> = [];
  const missing: string[] = [];

  for (const image of managedImages) {
    const file = managedItemImageFile(image);
    if (!file) continue;
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error('not_a_file');
      available.push({ image, file, filename: path.basename(file) });
    } catch {
      missing.push(image);
    }
  }

  // Before item uploads were stored as files, DVinyl saved them as JPEG data URLs in
  // MongoDB. Move those legacy values into the ZIP too. The live database is untouched;
  // only backup.json is rewritten, so restoring the archive also performs the migration.
  const inlineReplacements = new Map<string, string>();
  const usedImages = new Set(managedImages);
  for (const image of imageValues) {
    const buffer = legacyInlineJpeg(image);
    if (!buffer) continue;
    let filename: string;
    let portablePath: string;
    do {
      filename = `item-${crypto.randomUUID()}.jpg`;
      portablePath = `/uploads/items/${filename}`;
    } while (usedImages.has(portablePath));
    usedImages.add(portablePath);
    inline.push({ image: portablePath, buffer, filename });
    inlineReplacements.set(image, portablePath);
  }
  rewriteBackupImages(archivedData, inlineReplacements);
  // Each item is written as the historical export wrote it, its moved images rewritten.
  if ('albums' in archivedData) archivedData.albums = async function* () {
    for await (const album of eachRecord(albums)) {
      const copy = { albums: [cloneForArchive(album)] };
      rewriteBackupImages(copy, inlineReplacements);
      yield copy.albums[0];
    }
  };

  archivedData.metadata = {
      ...(archivedData?.metadata || {}),
      imageArchive: {
        version: 1,
        included: available.length + inline.length,
        legacyInlineImages: inline.length,
        missing
      }
  };

  onReady?.();

  const archive = new OutputZipFile();
  let backupJson: Readable | null = null;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      backupJson?.destroy();
      (archive.outputStream as any).destroy(err);
      reject(err);
    };

    archive.outputStream.on('error', fail);
    output.on('finish', finish);
    output.on('error', fail);
    // A download the browser gives up on closes the response without finishing it: stop
    // there, rather than wait forever with the items half read.
    output.on('close', () => {
      if (!output.writableFinished) fail(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }));
    });
    archive.outputStream.pipe(output);
    // Written from a stream opened when the archive reaches it, not built as one string.
    archive.addReadStreamLazy('backup.json', { compress: true, compressionLevel: 9 }, (done: (err: Error | null, stream: any) => void) => {
      backupJson = jsonStream(archivedData);
      backupJson.on('error', fail);
      done(null, backupJson);
    });
    for (const image of available) {
      archive.addFile(image.file, `images/${image.filename}`, { compress: true, compressionLevel: 9 });
    }
    for (const image of inline) {
      archive.addBuffer(image.buffer, `images/${image.filename}`, { compress: true, compressionLevel: 9 });
    }
    archive.end();
  });
}

/**
 * Reads only the two entry shapes DVinyl creates. Nothing is extracted by path, which
 * prevents traversal, and every restored image receives a fresh UUID to avoid collisions.
 */
export async function readBackupArchive(file: string): Promise<ImportedBackupArchive> {
  const importedImages: string[] = [];
  let directory: InputZipFile | undefined;
  try {
    directory = await openPromise(file, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: true,
      validateEntrySizes: true,
      strictFileNames: true
    });
    if (directory.entryCount > MAX_BACKUP_ENTRIES) throw new Error('backup_too_many_entries');

    const seen = new Set<string>();
    let declaredBytes = 0;
    let jsonEntry: Entry | undefined;
    const imageEntries = new Map<string, Entry>();

    for await (const entry of directory.eachEntry()) {
      const entryPath = entry.fileName;
      if (entryPath.endsWith('/') && entryPath === 'images/') continue;
      if (entryPath.endsWith('/') || seen.has(entryPath) || entryPath.includes('\\')) {
        throw new Error('backup_invalid_entry');
      }
      seen.add(entryPath);
      if (entry.isEncrypted()) throw new Error('backup_encrypted_entry');
      if (!entry.canDecodeFileData()) throw new Error('backup_unsupported_entry');

      declaredBytes += entry.uncompressedSize;
      if (declaredBytes > MAX_BACKUP_UNCOMPRESSED_BYTES) throw new Error('backup_too_large');

      if (entryPath === 'backup.json') {
        if (entry.uncompressedSize > MAX_BACKUP_JSON_BYTES) throw new Error('backup_json_too_large');
        jsonEntry = entry;
        continue;
      }

      const match = ARCHIVE_IMAGE.exec(entryPath);
      const filename = match?.[1];
      if (!filename || entry.uncompressedSize > MAX_ARCHIVED_IMAGE_BYTES) {
        throw new Error('backup_invalid_entry');
      }
      imageEntries.set(`/uploads/items/${filename}`, entry);
    }

    if (!jsonEntry) throw new Error('backup_json_missing');
    const json = await readEntryBuffer(directory, jsonEntry, MAX_BACKUP_JSON_BYTES);
    const data = JSON.parse(json.toString('utf8'));
    const referenced = backupImages(data);
    const replacements = new Map<string, string>();

    for (const image of referenced) {
      const entry = imageEntries.get(image);
      if (!entry) continue;
      const buffer = await readEntryBuffer(directory, entry, MAX_ARCHIVED_IMAGE_BYTES);
      if (!imageExtensionOf(buffer)) throw new Error('backup_invalid_image');
      const replacement = await storeItemImage(buffer);
      importedImages.push(replacement);
      replacements.set(image, replacement);
    }

    rewriteBackupImages(data, replacements);
    return { data, importedImages };
  } catch (err) {
    try {
      await deleteUnusedManagedItemImages(importedImages);
    } catch (cleanupError) {
      console.warn('[BACKUP] Failed to clean an invalid archive import:', cleanupError);
    }
    throw err;
  } finally {
    directory?.close();
  }
}
