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
    new DataView(version).setUint32(4, 2, true);
    expect(() => decodeTile(version)).toThrow(/version/);
    expect(() => decodeTile(bytes.slice(0, bytes.byteLength - 1))).toThrow(/length/);
    expect(() => decodeTile(bytes.slice(0, 8))).toThrow(/short/);
    const range = bytes.slice(0);
    new DataView(range).setUint32(16 + 36, 9, true);
    expect(() => decodeTile(range)).toThrow(/range/);
  });
});
