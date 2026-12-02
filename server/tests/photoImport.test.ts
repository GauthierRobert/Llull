/**
 * VIZ1-b host side: a reference photo enters the image asset store as PNG (a JPEG is converted, EXIF orientation applied), `file=` / `maskFile=` of
 * compare_to_photo through the CLI, and `--save` of the diff picture.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { decodePng } from '@lib/pngDecode';
import { encodePng } from '@lib/png';

const CACHE = mkdtempSync(path.join(tmpdir(), 'llull-photo-cache-'));
process.env['LLULL_IMAGE_CACHE'] = CACHE;

import { EXIT_OK, runCli, type CliIo } from '../src/cli/main';
import { withFileContent } from '../src/cli/exchange';
import { exifOrientation, orientPixels } from '../src/imageAssets/exifOrientation';
import { photoToPng } from '../src/imageAssets/photoImport';
import { defaultImageAssetStore } from '../src/imageAssets/store';
import { saveDataFiles } from '../src/cli/saveFiles';

const dir = mkdtempSync(path.join(tmpdir(), 'llull-photo-files-'));
afterAll(() => {
  rmSync(CACHE, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

/** A `width` x `height` RGBA picture: dark rectangle on white. */
function picture(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let y = height / 4; y < (3 * height) / 4; y++)
    for (let x = width / 4; x < (3 * width) / 4; x++) rgba.set([40, 60, 90, 255], (y * width + x) * 4);
  return rgba;
}

/** A JPEG with an EXIF APP1 segment holding `orientation`. */
function jpegWithOrientation(width: number, height: number, orientation: number): Uint8Array {
  const plain = jpeg.encode({ width, height, data: picture(width, height) }, 95).data;
  const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const length = body.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 255, ...body, ...plain.subarray(2)]);
}

describe('photoToPng', () => {
  it('converts a JPEG to a PNG of the same size whose pixels follow the picture', () => {
    const out = photoToPng(jpegWithOrientation(64, 48, 1));
    const decoded = decodePng(out);
    if ('code' in decoded) throw new Error(decoded.message);
    expect([decoded.image.width, decoded.image.height]).toEqual([64, 48]);
    const at = (x: number, y: number): number[] => Array.from(decoded.image.rgba.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3));
    expect(at(32, 24)[2]).toBeLessThan(140);
    expect(at(2, 2)[0]).toBeGreaterThan(230);
  });

  it('turns the picture upright by its EXIF orientation (6 swaps the sides and puts the left edge on top)', () => {
    expect(exifOrientation(jpegWithOrientation(64, 48, 6))).toBe(6);
    const decoded = decodePng(photoToPng(jpegWithOrientation(64, 48, 6)));
    if ('code' in decoded) throw new Error(decoded.message);
    expect([decoded.image.width, decoded.image.height]).toEqual([48, 64]);
  });

  it('keeps a decodable PNG as is and refuses interlaced PNG, other formats and a damaged JPEG', () => {
    const png = encodePng(8, 8, picture(8, 8), true);
    expect(photoToPng(png)).toBe(png);
    const interlaced = Uint8Array.from(png);
    interlaced[28] = 1;
    expect(() => photoToPng(interlaced)).toThrow(/not a usable PNG/);
    expect(() => photoToPng(Uint8Array.from([1, 2, 3, 4]))).toThrow(/PNG or a JPEG/);
    expect(() => photoToPng(jpegWithOrientation(32, 32, 1).subarray(0, 300))).toThrow(/cannot be decoded/);
  });
});

describe('exifOrientation / orientPixels', () => {
  it('reads 1 when there is no EXIF, a hostile segment length or a missing IFD', () => {
    const plain = jpeg.encode({ width: 8, height: 8, data: picture(8, 8) }, 90).data;
    expect(exifOrientation(plain)).toBe(1);
    expect(exifOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45]))).toBe(1);
    const broken = Uint8Array.from(jpegWithOrientation(8, 8, 3));
    broken[17] = 0xff;
    expect(exifOrientation(broken)).toBe(1);
    expect(exifOrientation(jpegWithOrientation(8, 8, 9))).toBe(1);
  });

  it('maps a marked pixel of a 2 x 1 picture for every orientation', () => {
    const rgba = Uint8Array.from([1, 0, 0, 255, 2, 0, 0, 255]);
    const first = (orientation: number): number[] => {
      const out = orientPixels(rgba, 2, 1, orientation);
      return [out.width, out.height, ...Array.from({ length: out.width * out.height }, (_, i) => out.rgba[i * 4] ?? 0)];
    };
    expect(first(1)).toEqual([2, 1, 1, 2]);
    expect(first(2)).toEqual([2, 1, 2, 1]);
    expect(first(3)).toEqual([2, 1, 2, 1]);
    expect(first(4)).toEqual([2, 1, 1, 2]);
    expect(first(5)).toEqual([1, 2, 1, 2]);
    expect(first(6)).toEqual([1, 2, 1, 2]);
    expect(first(7)).toEqual([1, 2, 2, 1]);
    expect(first(8)).toEqual([1, 2, 2, 1]);
  });
});

describe('compare_to_photo through the CLI', () => {
  const photo = path.join(dir, 'part.jpg');
  const maskFile = path.join(dir, 'mask.png');
  writeFileSync(photo, jpegWithOrientation(96, 72, 1));
  writeFileSync(maskFile, encodePng(96, 72, picture(96, 72), true));

  const io = (out: string[]): CliIo => ({
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    readStdin: () => Promise.resolve(''),
    env: {},
    prepareKernel: async () => undefined,
  });

  it('file= stores the photo as PNG and maskFile= the mask; both become 64 hex keys', () => {
    const params = withFileContent('compare_to_photo', {
      file: photo,
      maskFile,
      camera: { kind: 'viewpoint', viewpointId: 'vp-1' },
    }) as Record<string, unknown>;
    expect(params['imageKey']).toMatch(/^[0-9a-f]{64}$/);
    expect(params['maskKey']).toMatch(/^[0-9a-f]{64}$/);
    expect(params['file']).toBeUndefined();
    expect(params['maskFile']).toBeUndefined();
    const stored = defaultImageAssetStore().readImage(params['imageKey'] as string);
    expect(stored?.[1]).toBe(0x50);
    expect(() => withFileContent('compare_to_photo', { file: path.join(dir, 'missing.jpg') })).toThrow();
  });

  it('runs on a local document and --save writes the diff picture as a PNG', async () => {
    const doc = path.join(dir, 'review.llull');
    const out: string[] = [];
    expect(await runCli(['new', '--doc', doc], io(out))).toBe(EXIT_OK);
    expect(await runCli(['add_box', 'size=[40,30,20]', '--doc', doc], io(out))).toBe(EXIT_OK);
    const view = { name: 'photo', camera: { projection: 'perspective', eye: [60, -90, 70], direction: [-60, 90, -70], fovDeg: 40 } };
    writeFileSync(path.join(dir, 'view.json'), JSON.stringify(view));
    expect(await runCli(['save_viewpoint', '--param-file', path.join(dir, 'view.json'), '--doc', doc], io(out))).toBe(EXIT_OK);
    writeFileSync(
      path.join(dir, 'cmp.json'),
      JSON.stringify({ file: photo, camera: { kind: 'viewpoint', viewpointId: 'vp-1' }, width: 96 }),
    );
    const target = path.join(dir, 'out', 'diff.png');
    const text: string[] = [];
    const code = await runCli(
      ['compare_to_photo', '--param-file', path.join(dir, 'cmp.json'), '--save', target, '--doc', doc, '--json'],
      io(text),
    );
    expect(text.join('')).toContain('compare_to_photo');
    expect(code).toBe(EXIT_OK);
    const written = decodePng(readFileSync(target));
    if ('code' in written) throw new Error(written.message);
    expect([written.image.width, written.image.height]).toEqual([96, 72]);
  });

  it('saveDataFiles copies a stored picture, into a directory under its key prefix, and refuses a key this machine does not hold', () => {
    const key = defaultImageAssetStore().writeImage(encodePng(4, 4, picture(4, 4)));
    const into = path.join(dir, 'pictures');
    const saved = saveDataFiles({ diff: { imageKey: key } }, `${into}/`, undefined, 'compare_to_photo');
    expect(saved[0]?.path).toBe(path.join(into, `${key.slice(0, 12)}.png`));
    expect(() => saveDataFiles({ diff: { imageKey: key } }, path.join(dir, 'other.png'), undefined, 'measure_distance')).toThrow(
      /no data.svg/,
    );
    expect(() => saveDataFiles({ diff: { imageKey: 'f'.repeat(64) } }, path.join(dir, 'x.png'), undefined, 'compare_to_photo')).toThrow(
      /not in the image asset store/,
    );
  });
});
