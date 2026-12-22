import path from 'path';
import { promises as fs } from 'fs';
import { imageExtensionOf } from './itemImageStorage';

export const AVATARS_DIR = path.join(__dirname, '../public/uploads/avatars');
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/**
 * Stores a profile picture and returns the path kept on the account, or null when the
 * bytes are no picture. As for item images, the name and the type announced with the file
 * decide nothing: the extension is what the static server names the content after.
 */
export async function storeAvatar(buffer: Buffer, userId: unknown): Promise<string | null> {
  const extension = imageExtensionOf(buffer);
  if (!extension) return null;
  await fs.mkdir(AVATARS_DIR, { recursive: true });
  // The timestamp keeps browsers from showing the previous picture out of their cache.
  const filename = `avatar-${userId}-${Date.now()}.${extension}`;
  await fs.writeFile(path.join(AVATARS_DIR, filename), buffer);
  return `/uploads/avatars/${filename}`;
}
