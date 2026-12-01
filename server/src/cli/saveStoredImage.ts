/** `--save` of a result that names a picture in the image asset store (`data.diff.imageKey` of compare_to_photo): the PNG is copied from the store. */

import fs from 'fs';
import path from 'path';
import { isRecord } from '@lib/isRecord';
import { defaultImageAssetStore, isImageAssetKey } from '../imageAssets/store';

/** The key of the stored picture `data` names, or null. */
export function storedImageKey(data: unknown): string | null {
  const diff = isRecord(data) ? data['diff'] : undefined;
  const key = isRecord(diff) ? diff['imageKey'] : undefined;
  return typeof key === 'string' && isImageAssetKey(key) ? key : null;
}

/**
 * Writes the stored picture to `target` (a directory keeps `<key prefix>.png`); null when `data` names none.
 * @failure the picture is not in this machine's image store -> Error
 */
export function saveStoredImage(data: unknown, target: string): { path: string; bytes: number } | null {
  const key = storedImageKey(data);
  if (key === null) return null;
  const bytes = defaultImageAssetStore().readImage(key);
  if (bytes === null) throw new Error(`the picture ${key} is not in the image asset store of this machine (LLULL_IMAGE_CACHE)`);
  const directory = target.endsWith('/') || (fs.existsSync(target) && fs.statSync(target).isDirectory());
  const destination = directory ? path.join(target, `${key.slice(0, 12)}.png`) : target;
  fs.mkdirSync(path.dirname(path.resolve(destination)), { recursive: true });
  fs.writeFileSync(destination, bytes);
  return { path: destination, bytes: bytes.length };
}
