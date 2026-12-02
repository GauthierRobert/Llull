/**
 * Reference photographs (VIZ1-b): `compare_to_photo` reads PNG only (core has no JPEG decoder), so the host converts a JPEG to PNG before the
 * photo enters the image asset store. Decoder: `jpeg-js` (pure JS, BSD-3-Clause, baseline + progressive). The EXIF orientation of a camera
 * photo is applied (the pixels are turned upright), so the stored PNG is what the viewer sees.
 */

import { deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { pngChunk } from '@lib/png';
import { decodePng, PNG_MAX_PIXELS } from '@lib/pngDecode';
import { readImageHeader } from '@lib/imageHeader';
import { exifOrientation, orientPixels } from './exifOrientation';

const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** jpeg-js memory cap (MB) for one decode: measured, a 7000 x 5700 (39.9 MP) JPEG fails at 512 and 768 and decodes at 1024 (RSS about 1.8 GB with the test encoder). */
const JPEG_MEMORY_MB = 1024;

/** PNG bytes (8-bit RGBA, zlib level 6, no filter) of a `width` x `height` RGBA image. */
function encodePngNative(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const parts = [SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => (out.set(part, offset), offset + part.length), 0);
  return out;
}

/**
 * The photo as PNG bytes: a PNG is checked (decodable, not interlaced, within the pixel limit) and kept as is; a JPEG is decoded, turned upright by its
 * EXIF orientation and re-encoded.
 * @failure not a PNG / JPEG, an undecodable or oversized image, an interlaced PNG -> Error with the reason
 */
export function photoToPng(bytes: Uint8Array): Uint8Array {
  const header = readImageHeader(bytes);
  if (header?.format === 'png') {
    const decoded = decodePng(bytes);
    if ('code' in decoded) throw new Error(`the photo is not a usable PNG: ${decoded.message}`);
    return bytes;
  }
  if (header?.format !== 'jpeg') throw new Error('a reference photo must be a PNG or a JPEG file');
  if (header.width * header.height > PNG_MAX_PIXELS)
    throw new Error(`the photo is ${header.width} x ${header.height}: over ${PNG_MAX_PIXELS} pixels`);
  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: PNG_MAX_PIXELS / 1e6,
      maxMemoryUsageInMB: JPEG_MEMORY_MB,
    });
  } catch (error) {
    throw new Error(`the JPEG cannot be decoded: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (decoded.width * decoded.height > PNG_MAX_PIXELS)
    throw new Error(`the JPEG decodes to ${decoded.width} x ${decoded.height}: over ${PNG_MAX_PIXELS} pixels`);
  const upright = orientPixels(decoded.data, decoded.width, decoded.height, exifOrientation(bytes));
  return encodePngNative(upright.width, upright.height, upright.rgba);
}
