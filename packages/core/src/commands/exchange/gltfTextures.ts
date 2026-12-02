/**
 * Embedded images of a glTF file (bufferView or data: URI, PNG / JPEG) stored as document textures through `ctx.imageAssets`, under the limits of
 * `import_texture` (side cap, decoded-memory budget). A texture that cannot be stored is skipped with a warning: the factors of its material stay.
 */

import type { ImageAssetPort } from '../../geometry/imageAssets';
import { base64ToUint8Array } from '../../lib/base64';
import { type ImageSource, type StoredTextures, storeImages } from './exchangeTextures';
import type { CadDocument } from '../../model/types';
import type { GltfBuffers } from './gltfContainer';
import { nonNegative } from './gltfAccessors';
import { type Json, indexOf, listAt } from './gltfJson';
import { isRecord } from '../../lib/isRecord';

/** Bytes of image `index`, or the reason it is not readable here. */
function imageBytes(json: Json, buffers: GltfBuffers, index: number): Uint8Array | string {
  const image = listAt(json, 'images', 'glTF')[index];
  if (!isRecord(image)) return 'the image is not an object';
  const uri = image['uri'];
  if (typeof uri === 'string') {
    const at = uri.indexOf(';base64,');
    if (!uri.startsWith('data:') || at < 0) return 'it is an external file (only embedded images are read)';
    return base64ToUint8Array(uri.slice(at + 8)) ?? 'its data: URI is not valid base64';
  }
  if (image['bufferView'] === undefined) return 'it has neither a uri nor a bufferView';
  const views = listAt(json, 'bufferViews', 'glTF');
  const view = views[indexOf(image['bufferView'], views.length, `images[${index}].bufferView`)];
  if (!isRecord(view)) return 'its bufferView is not an object';
  const data = buffers.bytes(indexOf(view['buffer'], Number.MAX_SAFE_INTEGER, 'bufferView.buffer'));
  const offset = nonNegative(view['byteOffset'], 'bufferView.byteOffset');
  const length = nonNegative(view['byteLength'], 'bufferView.byteLength', false);
  return offset + length <= data.length ? data.subarray(offset, offset + length) : 'its bufferView runs past its buffer';
}

/** Stores every placeholder of `wanted` (sorted, deterministic ids) through `exchangeTextures`. */
export function storeTextures(
  doc: CadDocument,
  wanted: ReadonlySet<string>,
  json: Json,
  buffers: GltfBuffers,
  assets: ImageAssetPort | null | undefined,
): StoredTextures {
  const images = listAt(json, 'images', 'glTF');
  const sorted = [...wanted].sort((a, b) => Number(a.split('|')[0]) - Number(b.split('|')[0]) || a.localeCompare(b));
  const sources = sorted.map((placeholder): ImageSource => {
    const [imageText = '0', space = 'srgb'] = placeholder.split('|');
    const image = Number(imageText);
    const given = (images[image] as Json | undefined)?.['name'];
    const base = typeof given === 'string' && given !== '' ? given : `gltf image ${image}`;
    let bytes: Uint8Array | string;
    try {
      bytes = imageBytes(json, buffers, image);
    } catch (error) {
      bytes = error instanceof Error ? error.message : 'unreadable';
    }
    return { placeholder, space: space === 'linear' ? 'linear' : 'srgb', name: base, bytes };
  });
  return storeImages(doc, sources, assets, 'GLTF_TEXTURES_SKIPPED');
}
