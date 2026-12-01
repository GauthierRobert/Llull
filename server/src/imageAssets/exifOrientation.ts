/** EXIF orientation of a JPEG (tag 0x0112 of IFD0) and the pixel transform that makes the picture upright. */

import { sample } from '@lib/sample';
import { stringFromCharCodes } from '@lib/charCodes';

const APP1 = 0xe1;
const ORIENTATION_TAG = 0x0112;
/** The TIFF header + IFD0 entries are read from this many bytes of APP1 at most. */
const MAX_IFD_ENTRIES = 256;

/** EXIF orientation 1-8 of the JPEG `bytes`; 1 (upright) when absent or unreadable. */
export function exifOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
    const marker = sample(bytes, at + 1);
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(at + 2);
    const body = at + 4;
    if (marker === APP1 && length >= 16 && body + 6 <= bytes.length && stringFromCharCodes(bytes.subarray(body, body + 4)) === 'Exif') {
      const tiff = body + 6;
      const little = bytes[tiff] === 0x49;
      const u16 = (offset: number): number => (offset + 2 <= bytes.length ? view.getUint16(offset, little) : 0);
      const u32 = (offset: number): number => (offset + 4 <= bytes.length ? view.getUint32(offset, little) : 0);
      const ifd = tiff + u32(tiff + 4);
      const entries = Math.min(u16(ifd), MAX_IFD_ENTRIES);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (u16(entry) === ORIENTATION_TAG) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    at += 2 + length;
  }
  return 1;
}

/** `rgba` turned upright for EXIF `orientation` (1 = unchanged; 2-4 mirror / rotate 180; 5-8 swap the sides). */
export function orientPixels(
  rgba: Uint8Array,
  width: number,
  height: number,
  orientation: number,
): { width: number; height: number; rgba: Uint8Array } {
  if (orientation === 1) return { width, height, rgba };
  const swap = orientation >= 5;
  const [outWidth, outHeight] = swap ? [height, width] : [width, height];
  const out = new Uint8Array(rgba.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [dx, dy] = (
        [
          [x, y],
          [width - 1 - x, y],
          [width - 1 - x, height - 1 - y],
          [x, height - 1 - y],
          [y, x],
          [height - 1 - y, x],
          [height - 1 - y, width - 1 - x],
          [y, width - 1 - x],
        ] as const
      )[orientation - 1] as readonly [number, number];
      out.set(rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4), (dy * outWidth + dx) * 4);
    }
  return { width: outWidth, height: outHeight, rgba: out };
}
