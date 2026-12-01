/**
 * PNG decoder (the reader side of `png.ts`): non-interlaced images of every colour type (grey, RGB, palette, grey + alpha, RGBA) at 1-16 bits per
 * sample, to 8-bit RGBA (16-bit samples keep their high byte). Pure, never throws: a hostile file is a named refusal. Sizes are checked against
 * the limits BEFORE anything is allocated (`tRNS` colour keys of grey / RGB images are ignored: those pixels stay opaque; palette `tRNS` is applied), every chunk CRC is verified, and the inflated size is capped at what the header declares.
 */

import { sample } from './sample';
import { crc32 } from './crc32';
import { inflateRaw } from './inflate';

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** `width * height * 4` bytes, straight (non-premultiplied) alpha, row-major from the top-left. */
  readonly rgba: Uint8Array;
}

type PngDecodeCode =
  | 'PNG_NOT_PNG'
  | 'PNG_TRUNCATED'
  | 'PNG_CRC'
  | 'PNG_HEADER'
  | 'PNG_TOO_LARGE'
  | 'PNG_INTERLACED'
  | 'PNG_UNSUPPORTED'
  | 'PNG_DATA';

interface PngRefusal {
  readonly code: PngDecodeCode;
  readonly message: string;
}

export type PngDecodeResult = { readonly image: DecodedImage } | PngRefusal;

/** Pixel count above which a PNG is refused (an RGBA copy is 4 bytes per pixel). */
export const PNG_MAX_PIXELS = 40_000_000;
/** Longest side accepted. */
const PNG_MAX_SIDE = 32768;

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

interface Header {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
}

const refuse = (code: PngDecodeCode, message: string): PngRefusal => ({ code, message });

function readHeader(data: Uint8Array, maxPixels: number): Header | PngRefusal {
  if (data.length !== 13) return refuse('PNG_HEADER', 'IHDR is not 13 bytes');
  const view = new DataView(data.buffer, data.byteOffset, 13);
  const [width, height, depth, colorType] = [view.getUint32(0), view.getUint32(4), sample(data, 8), sample(data, 9)];
  if (width === 0 || height === 0) return refuse('PNG_HEADER', 'a side is 0');
  if (width > PNG_MAX_SIDE || height > PNG_MAX_SIDE || width * height > maxPixels)
    return refuse('PNG_TOO_LARGE', `${width} x ${height} exceeds the limit of ${maxPixels} pixels / ${PNG_MAX_SIDE} per side`);
  if (!(DEPTHS[colorType] ?? []).includes(depth))
    return refuse('PNG_UNSUPPORTED', `colour type ${colorType} at ${depth} bits is not a PNG mode`);
  if (data[10] !== 0 || data[11] !== 0) return refuse('PNG_HEADER', 'unknown compression or filter method');
  if (data[12] === 1) return refuse('PNG_INTERLACED', 'Adam7 interlaced PNG is not supported; re-save the image without interlacing');
  if (data[12] !== 0) return refuse('PNG_HEADER', 'unknown interlace method');
  return { width, height, depth, colorType };
}

interface Chunks {
  readonly header: Header;
  readonly palette: Uint8Array | null;
  readonly paletteAlpha: Uint8Array | null;
  readonly compressed: Uint8Array;
}

/** Walks the chunks (CRC-checked) and gathers IHDR, PLTE, tRNS and the concatenated IDAT. */
function readChunks(bytes: Uint8Array, maxPixels: number): Chunks | PngRefusal {
  if (bytes.length < 8 || !SIGNATURE.every((value, index) => bytes[index] === value))
    return refuse('PNG_NOT_PNG', 'not a PNG file (signature)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let header: Header | null = null;
  let palette: Uint8Array | null = null;
  let paletteAlpha: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let ended = false;
  for (let at = 8; at < bytes.length && !ended; ) {
    if (at + 12 > bytes.length) return refuse('PNG_TRUNCATED', 'a chunk header is cut off');
    const length = view.getUint32(at);
    if (length > bytes.length - at - 12) return refuse('PNG_TRUNCATED', 'a chunk runs past the end of the file');
    const type = String.fromCharCode(sample(bytes, at + 4), sample(bytes, at + 5), sample(bytes, at + 6), sample(bytes, at + 7));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length))
      return refuse('PNG_CRC', `chunk ${type} fails its CRC`);
    if (header === null && type !== 'IHDR') return refuse('PNG_HEADER', 'the first chunk is not IHDR');
    if (type === 'IHDR') {
      if (header !== null) return refuse('PNG_HEADER', 'two IHDR chunks');
      const read = readHeader(body, maxPixels);
      if ('code' in read) return read;
      header = read;
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') paletteAlpha = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') ended = true;
    at += 12 + length;
  }
  if (header === null) return refuse('PNG_TRUNCATED', 'no IHDR chunk');
  if (idat.length === 0) return refuse('PNG_TRUNCATED', 'no IDAT chunk');
  const compressed = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  idat.reduce((offset, part) => (compressed.set(part, offset), offset + part.length), 0);
  return { header, palette, paletteAlpha, compressed };
}

/** The scanlines of a zlib stream, sized exactly as the header says. */
function inflateScanlines(compressed: Uint8Array, expected: number): Uint8Array | PngRefusal {
  const [cmf, flg] = [sample(compressed, 0), sample(compressed, 1)];
  if (compressed.length < 6 || (cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0 || (flg & 0x20) !== 0)
    return refuse('PNG_DATA', 'the image data is not a zlib stream');
  try {
    const raw = inflateRaw(compressed.subarray(2), expected);
    return raw.length === expected
      ? raw
      : refuse('PNG_DATA', `the image data inflates to ${raw.length} bytes, the header needs ${expected}`);
  } catch (error) {
    return refuse('PNG_DATA', (error as Error).message);
  }
}

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Reverses the per-row filters in place; false for an unknown filter type. */
function unfilter(raw: Uint8Array, rowBytes: number, rows: number, bpp: number): boolean {
  for (let y = 0; y < rows; y++) {
    const start = y * (rowBytes + 1);
    const filter = sample(raw, start);
    if (filter > 4) return false;
    const row = start + 1;
    const prior = y === 0 ? -1 : row - rowBytes - 1;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= bpp ? sample(raw, row + x - bpp) : 0;
      const up = prior >= 0 ? sample(raw, prior + x) : 0;
      const upLeft = prior >= 0 && x >= bpp ? sample(raw, prior + x - bpp) : 0;
      const predictor = sample([0, left, up, (left + up) >> 1, paeth(left, up, upLeft)], filter);
      raw[row + x] = (sample(raw, row + x) + predictor) & 0xff;
    }
  }
  return true;
}

/** One row's samples as bytes: 16-bit keep the high byte, packed samples are unpacked (greys scaled to 0-255, palette indices kept). */
function rowSamples(raw: Uint8Array, row: number, count: number, depth: number, scale: boolean): Uint8Array {
  if (depth === 8) return raw.subarray(row, row + count);
  const out = new Uint8Array(count);
  if (depth === 16) for (let i = 0; i < count; i++) out[i] = sample(raw, row + 2 * i);
  else {
    const mask = (1 << depth) - 1;
    const factor = scale ? 255 / mask : 1;
    for (let i = 0; i < count; i++) {
      const shift = 8 - depth * ((i % (8 / depth)) + 1);
      out[i] = Math.round(((sample(raw, row + Math.floor((i * depth) / 8)) >> shift) & mask) * factor);
    }
  }
  return out;
}

function toRgba(raw: Uint8Array, chunks: Chunks): DecodedImage {
  const { width, height, depth, colorType } = chunks.header;
  const channels = CHANNELS[colorType] as number;
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const s = rowSamples(raw, y * (rowBytes + 1) + 1, width * channels, depth, colorType === 0);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const i = x * channels;
      if (colorType === 3) {
        const palette = chunks.palette as Uint8Array;
        const entry = sample(s, i) * 3;
        [rgba[o], rgba[o + 1], rgba[o + 2]] = [sample(palette, entry), sample(palette, entry + 1), sample(palette, entry + 2)];
        rgba[o + 3] = chunks.paletteAlpha?.[sample(s, i)] ?? 255;
      } else if (colorType === 0 || colorType === 4) {
        [rgba[o], rgba[o + 1], rgba[o + 2]] = [sample(s, i), sample(s, i), sample(s, i)];
        rgba[o + 3] = colorType === 4 ? sample(s, i + 1) : 255;
      } else {
        [rgba[o], rgba[o + 1], rgba[o + 2]] = [sample(s, i), sample(s, i + 1), sample(s, i + 2)];
        rgba[o + 3] = colorType === 6 ? sample(s, i + 3) : 255;
      }
    }
  }
  return { width, height, rgba };
}

/**
 * Decodes a PNG to 8-bit RGBA.
 * @failure not a PNG, cut off, bad chunk CRC, bad header, over `maxPixels` / 32768 per side, interlaced (PNG_INTERLACED), a palette image without PLTE, a corrupt or wrongly sized zlib stream, a bad filter -> `{ code, message }`; never throws
 */
export function decodePng(bytes: Uint8Array, maxPixels: number = PNG_MAX_PIXELS): PngDecodeResult {
  const chunks = readChunks(bytes, maxPixels);
  if ('code' in chunks) return chunks;
  const { width, height, depth, colorType } = chunks.header;
  if (colorType === 3 && chunks.palette === null) return refuse('PNG_DATA', 'a palette image without a PLTE chunk');
  const channels = CHANNELS[colorType] as number;
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  const raw = inflateScanlines(chunks.compressed, height * (rowBytes + 1));
  if ('code' in raw) return raw;
  if (!unfilter(raw, rowBytes, height, Math.max(1, (channels * depth) >> 3)))
    return refuse('PNG_DATA', 'a scanline has an unknown filter type');
  return { image: toRgba(raw, chunks) };
}
