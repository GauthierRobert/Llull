import { describe, expect, it } from 'vitest';
import { encodePng, pngChunk } from '@lib/png';
import { decodePng, PNG_MAX_PIXELS, type DecodedImage } from '@lib/pngDecode';
import { createSeededRandom } from '@lib/seededRandom';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function adler(raw: Uint8Array): number {
  let [a, b] = [1, 0];
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** zlib stream of `raw` in stored blocks. */
function zlib(raw: Uint8Array): Uint8Array {
  const blocks: number[] = [0x78, 0x01];
  for (let at = 0; at < Math.max(raw.length, 1); at += 65535) {
    const length = Math.min(65535, raw.length - at);
    const last = at + 65535 >= raw.length ? 1 : 0;
    blocks.push(last, length & 255, length >> 8, ~length & 255, (~length >> 8) & 255, ...raw.subarray(at, at + length));
  }
  const sum = adler(raw);
  return Uint8Array.from([...blocks, sum >>> 24, (sum >>> 16) & 255, (sum >>> 8) & 255, sum & 255]);
}

const join = (parts: Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => Array.from(part)));

interface Spec {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
  readonly interlace?: number;
  readonly plte?: number[];
  readonly trns?: number[];
}

function header(spec: Spec): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, spec.width);
  view.setUint32(4, spec.height);
  data.set([spec.depth, spec.colorType, 0, 0, spec.interlace ?? 0], 8);
  return data;
}

/** A PNG with the scanlines `raw` (filter byte first on each row), already zlib-wrapped here. */
function png(spec: Spec, raw: Uint8Array, extra: Uint8Array[] = []): Uint8Array {
  return join([
    Uint8Array.from(SIGNATURE),
    pngChunk('IHDR', header(spec)),
    ...(spec.plte === undefined ? [] : [pngChunk('PLTE', Uint8Array.from(spec.plte))]),
    ...(spec.trns === undefined ? [] : [pngChunk('tRNS', Uint8Array.from(spec.trns))]),
    ...extra,
    pngChunk('IDAT', zlib(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

const decoded = (bytes: Uint8Array): DecodedImage => {
  const result = decodePng(bytes);
  if ('code' in result) throw new Error(`${result.code}: ${result.message}`);
  return result.image;
};
const refusal = (bytes: Uint8Array): string => {
  const result = decodePng(bytes);
  return 'code' in result ? result.code : 'decoded';
};

/** Rows with filter `type` applied to `rows` (bytes per pixel `bpp`): the encoder side of the five PNG filters. */
function filtered(rows: number[][], bpp: number, types: number[]): Uint8Array {
  const out: number[] = [];
  rows.forEach((row, y) => {
    const type = types[y % types.length] ?? 0;
    const prior = rows[y - 1] ?? row.map(() => 0);
    out.push(type);
    row.forEach((value, x) => {
      const [a, b, c] = [row[x - bpp] ?? 0, prior[x] ?? 0, prior[x - bpp] ?? 0];
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][type] ?? 0;
      out.push((value - predictor) & 255);
    });
  });
  return Uint8Array.from(out);
}

describe('decodePng: modes', () => {
  it('round-trips the encoder output, stored and compressed', () => {
    const rgba = Uint8Array.from({ length: 7 * 5 * 4 }, (_, i) => (i * 37 + 11) & 255);
    for (const compress of [false, true]) {
      const image = decoded(encodePng(7, 5, rgba, compress));
      expect([image.width, image.height]).toEqual([7, 5]);
      expect(image.rgba).toEqual(rgba);
    }
  });

  it('decodes every filter type (none, sub, up, average, paeth) on rgb rows', () => {
    const rows = [0, 1, 2, 3, 4].map((y) => Array.from({ length: 12 }, (_, x) => (x * 53 + y * 29 + 7) & 255));
    const image = decoded(png({ width: 4, height: 5, depth: 8, colorType: 2 }, filtered(rows, 3, [0, 1, 2, 3, 4])));
    rows.forEach((row, y) =>
      [0, 1, 2, 3].forEach((x) =>
        expect(Array.from(image.rgba.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4))).toEqual([...row.slice(x * 3, x * 3 + 3), 255]),
      ),
    );
  });

  it('decodes grey at 8 and 16 bits, grey + alpha, and scales packed greys to 0-255', () => {
    expect(Array.from(decoded(png({ width: 2, height: 1, depth: 8, colorType: 0 }, Uint8Array.from([0, 10, 200]))).rgba)).toEqual([
      10, 10, 10, 255, 200, 200, 200, 255,
    ]);
    expect(Array.from(decoded(png({ width: 1, height: 1, depth: 16, colorType: 0 }, Uint8Array.from([0, 0x80, 0x33]))).rgba)).toEqual([
      128, 128, 128, 255,
    ]);
    expect(Array.from(decoded(png({ width: 1, height: 1, depth: 8, colorType: 4 }, Uint8Array.from([0, 90, 40]))).rgba)).toEqual([
      90, 90, 90, 40,
    ]);
    expect(Array.from(decoded(png({ width: 1, height: 1, depth: 16, colorType: 4 }, Uint8Array.from([0, 90, 1, 40, 2]))).rgba)).toEqual([
      90, 90, 90, 40,
    ]);
    const bits = decoded(png({ width: 3, height: 1, depth: 1, colorType: 0 }, Uint8Array.from([0, 0b10100000])));
    expect(Array.from(bits.rgba.filter((_, i) => i % 4 === 0))).toEqual([255, 0, 255]);
    const two = decoded(png({ width: 4, height: 1, depth: 2, colorType: 0 }, Uint8Array.from([0, 0b00011011])));
    expect(Array.from(two.rgba.filter((_, i) => i % 4 === 0))).toEqual([0, 85, 170, 255]);
  });

  it('decodes rgb 16-bit by the high byte, rgba, and palette images with transparency', () => {
    expect(Array.from(decoded(png({ width: 1, height: 1, depth: 16, colorType: 2 }, Uint8Array.from([0, 1, 9, 2, 9, 3, 9]))).rgba)).toEqual(
      [1, 2, 3, 255],
    );
    expect(Array.from(decoded(png({ width: 1, height: 1, depth: 8, colorType: 6 }, Uint8Array.from([0, 1, 2, 3, 4]))).rgba)).toEqual([
      1, 2, 3, 4,
    ]);
    const palette = decoded(
      png(
        { width: 3, height: 1, depth: 2, colorType: 3, plte: [255, 0, 0, 0, 255, 0, 0, 0, 255], trns: [128] },
        Uint8Array.from([0, 0b00011000]),
      ),
    );
    expect(Array.from(palette.rgba)).toEqual([255, 0, 0, 128, 0, 255, 0, 255, 0, 0, 255, 255]);
    const indexed = decoded(png({ width: 2, height: 1, depth: 8, colorType: 3, plte: [1, 2, 3] }, Uint8Array.from([0, 0, 5])));
    expect(Array.from(indexed.rgba)).toEqual([1, 2, 3, 255, 0, 0, 0, 255]);
  });
});

describe('decodePng: wide pixels', () => {
  it('unfilters 16-bit RGBA (8 bytes per pixel) with Average and Paeth, and 1-bit rows with Paeth', () => {
    const rows = [0, 1, 2].map((y) => Array.from({ length: 16 }, (_, x) => (x * 41 + y * 17 + 5) & 255));
    const wide = decoded(png({ width: 2, height: 3, depth: 16, colorType: 6 }, filtered(rows, 8, [3, 4, 4])));
    rows.forEach((row, y) =>
      [0, 1].forEach((x) =>
        expect(Array.from(wide.rgba.subarray((y * 2 + x) * 4, (y * 2 + x) * 4 + 4))).toEqual([
          row[x * 8],
          row[x * 8 + 2],
          row[x * 8 + 4],
          row[x * 8 + 6],
        ]),
      ),
    );
    const bits = [
      [0b10110010, 0b01000000],
      [0b01101100, 0b10000000],
      [0b11110000, 0b11000000],
    ];
    const one = decoded(png({ width: 10, height: 3, depth: 1, colorType: 0 }, filtered(bits, 1, [4, 3, 4])));
    bits.forEach((row, y) =>
      expect(Array.from({ length: 10 }, (_, x) => one.rgba[(y * 10 + x) * 4])).toEqual(
        Array.from({ length: 10 }, (_, x) => (((row[x >> 3] ?? 0) >> (7 - (x & 7))) & 1) * 255),
      ),
    );
  });

  it('refuses a non-zero compression or filter method in IHDR', () => {
    const bad = Uint8Array.from(png({ width: 1, height: 1, depth: 8, colorType: 0 }, Uint8Array.from([0, 1])));
    const withMethod = (index: number): Uint8Array => {
      const copy = Uint8Array.from(bad);
      copy[index] = 1;
      const crc = pngChunk('IHDR', copy.subarray(16, 29)).subarray(21, 25);
      copy.set(crc, 29);
      return copy;
    };
    expect(refusal(withMethod(26))).toBe('PNG_HEADER');
    expect(refusal(withMethod(27))).toBe('PNG_HEADER');
  });
});

describe('decodePng: hostile input', () => {
  const good = png({ width: 4, height: 4, depth: 8, colorType: 6 }, new Uint8Array(4 * (16 + 1)));

  it('names every refusal', () => {
    expect(refusal(good)).toBe('decoded');
    expect(refusal(Uint8Array.from([1, 2, 3]))).toBe('PNG_NOT_PNG');
    expect(refusal(png({ width: 4, height: 4, depth: 8, colorType: 6, interlace: 1 }, new Uint8Array(68)))).toBe('PNG_INTERLACED');
    expect(refusal(png({ width: 4, height: 4, depth: 8, colorType: 6, interlace: 2 }, new Uint8Array(68)))).toBe('PNG_HEADER');
    expect(refusal(png({ width: 0, height: 4, depth: 8, colorType: 6 }, new Uint8Array(68)))).toBe('PNG_HEADER');
    expect(refusal(png({ width: 4, height: 4, depth: 3, colorType: 6 }, new Uint8Array(68)))).toBe('PNG_UNSUPPORTED');
    expect(refusal(png({ width: 4, height: 4, depth: 8, colorType: 5 }, new Uint8Array(68)))).toBe('PNG_UNSUPPORTED');
    expect(refusal(png({ width: 4, height: 4, depth: 8, colorType: 3 }, new Uint8Array(20)))).toBe('PNG_DATA');
    expect(refusal(png({ width: 1, height: 1, depth: 8, colorType: 0 }, Uint8Array.from([5, 9])))).toBe('PNG_DATA');
    expect(refusal(png({ width: 2, height: 2, depth: 8, colorType: 0 }, new Uint8Array(3)))).toBe('PNG_DATA');
  });

  it('refuses a huge declared size before allocating anything', () => {
    expect(refusal(png({ width: 0x7fffffff, height: 0x7fffffff, depth: 8, colorType: 6 }, new Uint8Array(2)))).toBe('PNG_TOO_LARGE');
    expect(refusal(png({ width: 40000, height: 1, depth: 8, colorType: 6 }, new Uint8Array(2)))).toBe('PNG_TOO_LARGE');
    expect(refusal(png({ width: 8000, height: 6000, depth: 8, colorType: 6 }, new Uint8Array(2)))).toBe('PNG_TOO_LARGE');
    expect(PNG_MAX_PIXELS).toBe(40_000_000);
    expect(decodePng(good, 10)).toMatchObject({ code: 'PNG_TOO_LARGE' });
  });

  it('refuses a damaged chunk (CRC), a chunk past the end, a missing IHDR / IDAT, a repeated IHDR and a bad zlib header', () => {
    const flipped = Uint8Array.from(good);
    flipped[good.length - 20] = (flipped[good.length - 20] ?? 0) ^ 1;
    expect(refusal(flipped)).toBe('PNG_CRC');
    const oversize = Uint8Array.from(good);
    new DataView(oversize.buffer).setUint32(8, 0x7fffffff);
    expect(refusal(oversize)).toBe('PNG_TRUNCATED');
    const body = (...chunks: Uint8Array[]): Uint8Array => join([Uint8Array.from(SIGNATURE), ...chunks]);
    const ihdr = pngChunk('IHDR', header({ width: 1, height: 1, depth: 8, colorType: 0 }));
    expect(refusal(body(ihdr, pngChunk('IEND', new Uint8Array(0))))).toBe('PNG_TRUNCATED');
    expect(refusal(body(pngChunk('IDAT', zlib(new Uint8Array(2)))))).toBe('PNG_HEADER');
    expect(refusal(body(ihdr, ihdr, pngChunk('IDAT', zlib(new Uint8Array(2)))))).toBe('PNG_HEADER');
    expect(refusal(body())).toBe('PNG_TRUNCATED');
    expect(refusal(body(pngChunk('IHDR', new Uint8Array(5)), pngChunk('IEND', new Uint8Array(0))))).toBe('PNG_HEADER');
    expect(refusal(body(ihdr, pngChunk('IDAT', Uint8Array.from([0x00, 0x00, 1, 2, 3, 4, 5, 6]))))).toBe('PNG_DATA');
    expect(refusal(body(ihdr, pngChunk('IDAT', Uint8Array.from([0x78, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))))).toBe('PNG_DATA');
  });

  it('stops an inflate bomb at the size the header declares', () => {
    const bomb = zlib(new Uint8Array(5000));
    const chunks = join([
      Uint8Array.from(SIGNATURE),
      pngChunk('IHDR', header({ width: 1, height: 1, depth: 8, colorType: 0 })),
      pngChunk('IDAT', bomb),
      pngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(refusal(chunks)).toBe('PNG_DATA');
  });

  it('never throws on truncation at any length, or on seeded random byte damage', () => {
    const rgba = Uint8Array.from({ length: 6 * 6 * 4 }, (_, i) => (i * 7) & 255);
    const sample = encodePng(6, 6, rgba, true);
    for (let length = 0; length < sample.length; length++) expect(() => decodePng(sample.subarray(0, length))).not.toThrow();
    const random = createSeededRandom(2024);
    for (let round = 0; round < 400; round++) {
      const damaged = Uint8Array.from(sample);
      for (let k = 0; k < 1 + (round % 4); k++) damaged[random.nextU32() % damaged.length] = random.nextU32() & 255;
      expect(() => decodePng(damaged)).not.toThrow();
    }
  });
});
