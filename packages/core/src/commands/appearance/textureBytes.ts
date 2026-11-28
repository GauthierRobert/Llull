/** Limits every texture import shares (`import_texture`, `import_gltf`, `import_usd`): a readable header, the side cap, the document memory budget. */

import { type TextureRecord, TEXTURE_MAX_DIMENSION, TEXTURE_MEMORY_BUDGET_BYTES, textureMemoryBytes } from '../../model/appearance';
import { type ImageHeader, readImageHeader } from '../../lib/imageHeader';

export type TextureProblem = {
  readonly code: 'TEXTURE_FORMAT_UNSUPPORTED' | 'TEXTURE_TOO_LARGE' | 'TEXTURE_BUDGET_EXCEEDED';
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>>;
};

/** The header of an image file within the side cap, or the refusal. */
export function checkTextureHeader(bytes: Uint8Array): { readonly header: ImageHeader } | TextureProblem {
  const header = readImageHeader(bytes);
  if (header === null || header.width < 1 || header.height < 1)
    return { code: 'TEXTURE_FORMAT_UNSUPPORTED', message: 'the file is not a readable PNG, JPEG or Radiance HDR image' };
  if (header.width > TEXTURE_MAX_DIMENSION || header.height > TEXTURE_MAX_DIMENSION)
    return {
      code: 'TEXTURE_TOO_LARGE',
      message: `${header.width} x ${header.height} px exceeds the ${TEXTURE_MAX_DIMENSION} px side cap`,
      detail: { width: header.width, height: header.height, maxDimension: TEXTURE_MAX_DIMENSION },
    };
  return { header };
}

/** Null when `header` fits next to `usedBytes` of decoded textures, else the budget refusal. */
export function checkTextureBudget(header: ImageHeader, usedBytes: number): TextureProblem | null {
  const needed = textureMemoryBytes(header);
  if (usedBytes + needed <= TEXTURE_MEMORY_BUDGET_BYTES) return null;
  return {
    code: 'TEXTURE_BUDGET_EXCEEDED',
    message: `${header.width} x ${header.height} ${header.format} needs ${needed} bytes decoded; ${usedBytes} of ${TEXTURE_MEMORY_BUDGET_BYTES} are already used`,
    detail: { usedBytes, neededBytes: needed, budgetBytes: TEXTURE_MEMORY_BUDGET_BYTES },
  };
}

/** The record of an image already checked (`key` = sha256 of `bytes`). */
export function textureRecordOf(
  id: string,
  name: string,
  key: string,
  header: ImageHeader,
  byteLength: number,
  colorSpace: TextureRecord['colorSpace'],
): TextureRecord {
  return { id, name, key, format: header.format, width: header.width, height: header.height, bytes: byteLength, colorSpace };
}
