/** Hostile-input table: image headers (PNG, JPEG, Radiance HDR) and the import_texture command (RV1 RV-M1). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { defaultContext } from '@core/commands/context';
import { readImageHeader } from '@lib/imageHeader';
import { base64ToUint8Array } from '@lib/base64';
import { deflateRaw } from '@lib/deflate';
import { encodePng, pngChunk } from '@lib/png';
import { decodePng } from '@lib/pngDecode';
import { sha256Hex } from '@lib/sha256';
import { photoToPng } from '@server/imageAssets/photoImport';
import { hdrBytes, jpegBytes, memoryImageAssets, pngBytes, toBase64 } from '../imageHeaderFixtures';
import { asBytes, type HostileReader } from './types';

const padded = (head: Uint8Array, records: number): Uint8Array => {
  const out = new Uint8Array(head.length + records);
  out.set(head);
  return out;
};

const isHeader = (result: unknown): boolean => typeof result === 'object' && result !== null && 'format' in result;

/** A 16 x 16 baseline JPEG (jpeg-js, quality 60): the valid sample of the photo importer. */
const JPEG_16 =
  base64ToUint8Array(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk8BDg4OExETJhUVJk81LTVPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT//AABEIABAAEAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AOh1P/j3X/fH8jW1D4jzc0/gr1/Rkelf8tfw/rVYjoY5T9v5fqSan/x7r/vj+RqaHxG2afwV6/oyPSv+Wv4f1qsR0Mcp+38v1P8A/9k=',
  ) ?? new Uint8Array();

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => (out.set(part, offset), offset + part.length), 0);
  return out;
};

/** A valid 8 x 8 PNG with `records` zero-length chunks (ancillary or IDAT) before IEND. */
function pngWithChunks(records: number, type: string): Uint8Array {
  const png = encodePng(8, 8, new Uint8Array(8 * 8 * 4).fill(200), true);
  return concat([
    png.subarray(0, png.length - 12),
    ...Array.from({ length: records }, () => pngChunk(type, new Uint8Array(0))),
    png.subarray(png.length - 12),
  ]);
}

/** A PNG of the given IHDR (8-bit grey) around `idat`. */
function pngOf(width: number, height: number, idat: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  return concat([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

const zlibOf = (raw: Uint8Array): Uint8Array => concat([Uint8Array.from([0x78, 0x01]), deflateRaw(raw), new Uint8Array(4)]);

/** The JPEG sample with `segments` inserted after SOI. */
const jpegWith = (segments: Uint8Array): Uint8Array => concat([JPEG_16.subarray(0, 2), segments, JPEG_16.subarray(2)]);

/** APP1 Exif segment whose TIFF part is `tiff` (little-endian header + `ifdOffset`, then `ifd`). */
function exifSegment(ifdOffset: number, ifd: readonly number[]): Uint8Array {
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, ifdOffset & 255, (ifdOffset >> 8) & 255, 0, 0, ...ifd];
  return Uint8Array.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body]);
}

/** The sample with its SOF0 segment repeated right after itself. */
function doubledFrame(): Uint8Array {
  const at = JPEG_16.findIndex((value, index) => value === 0xff && JPEG_16[index + 1] === 0xc0);
  const length = ((JPEG_16[at + 2] ?? 0) << 8) | (JPEG_16[at + 3] ?? 0);
  const frame = JPEG_16.subarray(at, at + 2 + length);
  return concat([JPEG_16.subarray(0, at + 2 + length), frame, JPEG_16.subarray(at + 2 + length)]);
}

/** photoToPng refuses by throwing: the harness reader reports a refusal as a value. */
function photoResult(bytes: Uint8Array): unknown {
  try {
    return photoToPng(bytes);
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
}

/** compare_to_photo on a document with one box and a saved viewpoint, the photo being the hostile bytes in a memory image store. */
function comparePhoto(bytes: Uint8Array): unknown {
  let doc = execute(createEmptyDocument(), 'add_box', { size: [40, 30, 20] }).document;
  doc = execute(doc, 'save_viewpoint', {
    name: 'v',
    camera: { projection: 'perspective', eye: [60, -90, 70], direction: [-60, 90, -70], up: [0, 0, 1], fovDeg: 40 },
  }).document;
  const images = memoryImageAssets({}, sha256Hex);
  const imageKey = images.writeImage(bytes);
  return execute(
    doc,
    'compare_to_photo',
    { imageKey, camera: { kind: 'viewpoint', viewpointId: 'vp-1' }, width: 128 },
    { ...defaultContext(), imageAssets: images },
  );
}

export const IMAGE_READERS: readonly HostileReader[] = [
  {
    name: 'image: readImageHeader (png, trailing bytes)',
    covers: ['core/src/lib/imageHeader.ts:readImageHeader'],
    input: 'bytes',
    build: (records) => padded(pngBytes(64, 64), records),
    extra: [
      {
        name: 'jpeg: 200000 fill bytes before the frame',
        input: () => Uint8Array.from([0xff, 0xd8, ...new Array<number>(200_000).fill(0xff), 0xc0]),
      },
      {
        name: 'jpeg: many empty segments',
        input: () => Uint8Array.from([0xff, 0xd8, ...Array.from({ length: 50_000 }, () => [0xff, 0xe0, 0, 2]).flat()]),
      },
      {
        name: 'hdr: header comment lines without a blank line',
        input: () => new TextEncoder().encode('#?RADIANCE\n' + '#c\n'.repeat(100_000)),
      },
      {
        name: 'hdr: a resolution line of 100000 digits',
        input: () => new TextEncoder().encode(`#?RADIANCE\n\n-Y ${'9'.repeat(100_000)} +X 1\n`),
      },
      { name: 'jpeg and hdr samples', input: () => padded(jpegBytes(5, 5), 100) },
      { name: 'hdr sample', input: () => hdrBytes(5, 5) },
    ],
    read: (input) => readImageHeader(asBytes(input)),
    accepts: isHeader,
  },
  {
    name: 'image: readImageHeader (hdr, newline run)',
    covers: ['core/src/lib/imageHeader.ts:readImageHeader'],
    input: 'bytes',
    build: (records) => new TextEncoder().encode('#?RADIANCE' + '\n'.repeat(records)),
    extra: [{ name: 'hdr: a header made of only newlines', input: () => new TextEncoder().encode('#?RADIANCE' + '\n'.repeat(65_526)) }],
    read: (input) => readImageHeader(asBytes(input)),
    accepts: (result) => result === null,
  },
  {
    name: 'image: import_texture (execute, png as base64)',
    covers: ['import_texture'],
    input: 'bytes',
    build: (records) => padded(pngBytes(64, 64), records),
    read: (input) => execute(createEmptyDocument(), 'import_texture', { name: 'hostile', base64: toBase64(asBytes(input)) }),
    accepts: (result) => (result as { affected: string[] }).affected.length > 0,
  },
  {
    name: 'image: decodePng (zero-length chunks before IEND)',
    covers: ['core/src/lib/pngDecode.ts:decodePng'],
    input: 'bytes',
    build: (records) => pngWithChunks(records, 'tEXt'),
    extra: [
      { name: 'png: 60000 empty IDAT chunks', input: () => pngWithChunks(60_000, 'IDAT') },
      { name: 'png: an inflate bomb (30 MB of zeros declared as 1 x 1)', input: () => pngOf(1, 1, zlibOf(new Uint8Array(30_000_000))) },
      { name: 'png: 32768 x 32768 IHDR', input: () => pngOf(32768, 32768, zlibOf(new Uint8Array(2))) },
      { name: 'png: truncated IDAT', input: () => pngWithChunks(3, 'tEXt').subarray(0, 60) },
      { name: 'png: a bad filter byte', input: () => pngOf(1, 1, zlibOf(Uint8Array.from([9, 0]))) },
    ],
    read: (input) => decodePng(asBytes(input)),
    accepts: (result) => typeof result === 'object' && result !== null && 'image' in result,
  },
  {
    name: 'image: photoToPng (jpeg with many APPn segments)',
    covers: ['../server/src/imageAssets/photoImport.ts:photoToPng'],
    input: 'bytes',
    build: (records) => jpegWith(Uint8Array.from({ length: records * 4 }, (_, i) => [0xff, 0xe2, 0, 2][i % 4] ?? 0)),
    extra: [
      { name: 'jpeg: two SOF segments', input: doubledFrame },
      { name: 'jpeg: EXIF IFD offset past the end', input: () => jpegWith(exifSegment(0xff00, [])) },
      { name: 'jpeg: EXIF IFD entry count 0xFFFF', input: () => jpegWith(exifSegment(8, [0xff, 0xff])) },
    ],
    read: (input) => photoResult(asBytes(input)),
    accepts: (result) => result instanceof Uint8Array,
  },
  {
    name: 'image: compare_to_photo (execute, hostile photo in a memory store)',
    covers: ['compare_to_photo'],
    input: 'bytes',
    build: () => encodePng(96, 72, new Uint8Array(96 * 72 * 4).fill(230), true),
    costly: true,
    read: (input) => comparePhoto(asBytes(input)),
    accepts: (result) => (result as { data?: unknown }).data !== undefined,
  },
];
