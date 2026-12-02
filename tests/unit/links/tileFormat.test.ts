import { describe, expect, it } from 'vitest';
import { tileBytes } from './tileBytes';
import { decodeTile, srgbByteToLinear, tileGpuBytes } from '@ui/viewport/3d/links/tileFormat';

describe('decodeTile', () => {
  const bytes = tileBytes(
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [[0, 1, 2]],
    [
      [255, 0, 128],
      [0, 0, 0],
      [255, 255, 255],
    ],
  );

  it('reads positions, indices and linearises sRGB colours', () => {
    const tile = decodeTile(bytes);
    expect([...tile.positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect([...tile.indices]).toEqual([0, 1, 2]);
    expect(tile.colors[0]).toBeCloseTo(1);
    expect(tile.colors[2]).toBeCloseTo(0.2158, 3);
    expect(tileGpuBytes(tile)).toBe(36 + 36 + 12);
  });

  it('reads the per-vertex member ids of a version 2 tile (the words follow the 3-byte colours, unaligned) and none from version 1', () => {
    const vertices = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ];
    const rgb = [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ];
    const tile = decodeTile(tileBytes(vertices, [[0, 1, 2]], rgb, [4, 4, 0xffffffff]));
    expect([...(tile.members ?? [])]).toEqual([4, 4, 0xffffffff]);
    expect(tileGpuBytes(tile)).toBe(36 + 36 + 12 + 12);
    expect(decodeTile(tileBytes(vertices, [[0, 1, 2]], rgb)).members).toBeUndefined();
    expect(() => decodeTile(tileBytes(vertices, [[0, 1, 2]], rgb, [1, 2, 3]).slice(0, -2))).toThrow(/length/);
  });

  it('maps sRGB 128 to ~0.2158 linear and the ends to themselves', () => {
    expect(srgbByteToLinear(0)).toBe(0);
    expect(srgbByteToLinear(255)).toBeCloseTo(1);
    expect(srgbByteToLinear(128)).toBeCloseTo(0.2158, 3);
  });

  it('rejects a bad magic, version, length and index', () => {
    const bad = bytes.slice(0);
    new DataView(bad).setUint32(0, 0, false);
    expect(() => decodeTile(bad)).toThrow(/magic/);
    const version = bytes.slice(0);
    new DataView(version).setUint32(4, 3, true);
    expect(() => decodeTile(version)).toThrow(/version/);
    expect(() => decodeTile(bytes.slice(0, bytes.byteLength - 1))).toThrow(/length/);
    expect(() => decodeTile(bytes.slice(0, 8))).toThrow(/short/);
    const range = bytes.slice(0);
    new DataView(range).setUint32(16 + 36, 9, true);
    expect(() => decodeTile(range)).toThrow(/range/);
  });
});
