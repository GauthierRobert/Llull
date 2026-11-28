/**
 * Images of an imported file stored as document textures through `ctx.imageAssets`, under the limits of `import_texture` (side cap, decoded-memory
 * budget). An image that cannot be stored is skipped with a warning: the factors of its material stay.
 */

import type { TextureRecord } from '../../model/appearance';
import { textureMemoryBytes } from '../../model/appearance';
import type { ImageAssetPort } from '../../geometry/imageAssets';
import { nextId } from '../../lib/id';
import { sha256Hex } from '../../lib/sha256';
import { checkTextureBudget, checkTextureHeader, textureRecordOf } from '../appearance/textureBytes';
import { documentTextureBytes } from '../appearance/textureUse';
import type { AppearanceModel } from '../../model/appearance';
import type { CadDocument } from '../../model/types';
import type { MaterialWarning } from './importPlan';

/** One image a file's materials use. `bytes` is a reason string when the image cannot be read here. */
export interface ImageSource {
  /** `"<image>|<srgb|linear>"`, the reference the material specs hold. */
  readonly placeholder: string;
  readonly space: 'srgb' | 'linear';
  readonly name: string;
  readonly bytes: Uint8Array | string;
}

export interface StoredTextures {
  readonly appearance: AppearanceModel | undefined;
  /** Placeholder -> texture id. */
  readonly ids: ReadonlyMap<string, string>;
  readonly warnings: readonly MaterialWarning[];
}

/** Stores `sources` in order (deterministic ids); without `assets` none is stored and one warning says so. `code` is the warning code (`GLTF_TEXTURES_SKIPPED`, `USD_TEXTURES_SKIPPED`). */
export function storeImages(
  doc: CadDocument,
  sources: readonly ImageSource[],
  assets: ImageAssetPort | null | undefined,
  code: string,
): StoredTextures {
  const warnings: MaterialWarning[] = [];
  if (sources.length === 0) return { appearance: doc.appearance, ids: new Map(), warnings };
  if (assets === null || assets === undefined) {
    warnings.push({
      code,
      message: `${sources.length} texture(s) skipped: this host has no image asset store; material factors were imported`,
    });
    return { appearance: doc.appearance, ids: new Map(), warnings };
  }
  const textures: Record<string, TextureRecord> = { ...doc.appearance?.textures };
  const order = [...(doc.appearance?.textureOrder ?? [])];
  const names = new Set(Object.values(textures).map((t) => t.name));
  const ids = new Map<string, string>();
  let used = documentTextureBytes(doc);
  for (const source of sources) {
    const skip = (why: string): void => void warnings.push({ code, message: `${source.name} skipped: ${why}` });
    const { bytes } = source;
    if (typeof bytes === 'string') {
      skip(bytes);
      continue;
    }
    const checked = checkTextureHeader(bytes);
    if ('code' in checked) {
      skip(`${checked.code} ${checked.message}`);
      continue;
    }
    const { header } = checked;
    const refusal =
      header.format === 'hdr'
        ? { code: 'TEXTURE_FORMAT_UNSUPPORTED', message: 'an HDR image is not a surface map' }
        : checkTextureBudget(header, used);
    if (refusal !== null) {
      skip(`${refusal.code} ${refusal.message}`);
      continue;
    }
    let key: string;
    try {
      key = assets.writeImage(bytes);
    } catch {
      skip('the image asset store could not write it');
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(key)) key = sha256Hex(bytes);
    let name = source.space === 'linear' ? `${source.name} (linear)` : source.name;
    for (let n = 2; names.has(name); n++) name = `${source.name} #${n}`;
    names.add(name);
    const id = nextId('tex');
    textures[id] = textureRecordOf(id, name, key, header, bytes.length, source.space);
    order.push(id);
    ids.set(source.placeholder, id);
    used += textureMemoryBytes(header);
  }
  return { appearance: ids.size === 0 ? doc.appearance : { ...doc.appearance, textures, textureOrder: order }, ids, warnings };
}
