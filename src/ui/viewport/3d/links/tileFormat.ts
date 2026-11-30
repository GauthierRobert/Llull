// Decoder of one mesh tile file (RV1 §5d): "LLMT", u32 version (1 or 2), u32 vertexCount, u32 triangleCount, f32 positions, u32 indices,
// u8 sRGB rgb per vertex, and in version 2 a u32 member id per vertex (RV1 §5f; version 1 has no member channel). Colours leave here LINEAR (three.js reads a `color` attribute as linear): the sRGB bytes go through a 256-entry table.

import { pow } from '@lib/pow';

export interface DecodedTile {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Linear-light rgb in 0..1, 3 floats per vertex. */
  readonly colors: Float32Array;
  /** Member id per vertex (the position of the source entity in the link's main component `order`), absent in a version 1 tile. */
  readonly members?: Uint32Array;
}

const HEADER_BYTES = 16;

const SRGB_TO_LINEAR: Float32Array = (() => {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    table[i] = c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
  }
  return table;
})();

/** sRGB byte (0..255) to linear 0..1. */
export function srgbByteToLinear(byte: number): number {
  return SRGB_TO_LINEAR[byte & 255] ?? 0;
}

/** Throws a descriptive Error on a bad magic, version or length. */
export function decodeTile(buffer: ArrayBuffer): DecodedTile {
  if (buffer.byteLength < HEADER_BYTES) throw new Error('tile too short');
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== 0x4c4c4d54) throw new Error('tile magic is not LLMT');
  const version = view.getUint32(4, true);
  if (version !== 1 && version !== 2) throw new Error(`tile version ${version} is not supported`);
  const vertexCount = view.getUint32(8, true);
  const triangleCount = view.getUint32(12, true);
  const positionBytes = vertexCount * 12;
  const indexBytes = triangleCount * 12;
  if (buffer.byteLength !== HEADER_BYTES + positionBytes + indexBytes + vertexCount * (version === 2 ? 7 : 3))
    throw new Error('tile length does not match its header');
  const positions = new Float32Array(buffer, HEADER_BYTES, vertexCount * 3);
  const indices = new Uint32Array(buffer, HEADER_BYTES + positionBytes, triangleCount * 3);
  for (const index of indices) if (index >= vertexCount) throw new Error('tile index out of range');
  const rgb = new Uint8Array(buffer, HEADER_BYTES + positionBytes + indexBytes, vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  for (let i = 0; i < rgb.length; i += 1) colors[i] = srgbByteToLinear(rgb[i] ?? 0);
  if (version === 1) return { positions, indices, colors };
  // the member words start 3 * vertexCount bytes after the colours, which is not always 4-aligned: copy
  const members = new Uint32Array(vertexCount);
  const wordsAt = HEADER_BYTES + positionBytes + indexBytes + vertexCount * 3;
  for (let i = 0; i < vertexCount; i += 1) members[i] = view.getUint32(wordsAt + i * 4, true);
  return { positions, indices, colors, members };
}

/** Bytes of a decoded tile (f32 positions + f32 colours + u32 indices + u32 members when present). Excludes the one extra index copy `tileMemberMesh` keeps once a member of the tile has been hidden. */
export function tileGpuBytes(tile: DecodedTile): number {
  return tile.positions.byteLength + tile.colors.byteLength + tile.indices.byteLength + (tile.members?.byteLength ?? 0);
}
