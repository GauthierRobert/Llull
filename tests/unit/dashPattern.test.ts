import { describe, expect, it } from 'vitest';
import { dashPositions } from '@core/geometry/dashPattern';

const segmentsOf = (flat: number[]): number[][] => Array.from({ length: flat.length / 6 }, (_, i) => flat.slice(i * 6, i * 6 + 6));

describe('dashPositions', () => {
  it('cuts one pair into dashes of the pattern', () => {
    const dashes = segmentsOf(dashPositions([0, 0, 0, 2, 0, 0], true, [0.5, 0.25]));
    expect(dashes.map((d) => [d[0], d[3]])).toEqual([
      [0, 0.5],
      [0.75, 1.25],
      [1.5, 2],
    ]);
  });

  it('carries the phase over a strip corner and restarts it on each pair', () => {
    const strip = segmentsOf(dashPositions([0, 0, 0, 0.75, 0, 0, 0.75, 1, 0], false, [0.5, 0.5]));
    expect(strip).toHaveLength(2);
    expect(strip[1]).toEqual([0.75, 0.25, 0, 0.75, 0.75, 0]);
    const pairs = segmentsOf(dashPositions([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], true, [0.5, 0.5]));
    expect(pairs.map((d) => d[1])).toEqual([0, 1]);
  });

  it('draws a dot as a short dash and skips a zero gap', () => {
    const dots = segmentsOf(dashPositions([0, 0, 0, 1, 0, 0], true, [0, 0.5]));
    expect(dots[0]![3]! - dots[0]![0]!).toBeGreaterThan(0);
    expect(dots[0]![3]! - dots[0]![0]!).toBeLessThan(0.05);
    expect(dots).toHaveLength(2);
    const noGap = segmentsOf(dashPositions([0, 0, 0, 1, 0, 0], true, [0.25, 0, 0.25, 0.25]));
    expect(noGap.length).toBeGreaterThan(0);
  });

  it.each<[string, number[]]>([
    ['empty pattern', []],
    ['single element', [1]],
    ['zero period', [0, 0]],
    ['negative length', [1, -1]],
    ['non-finite', [Infinity, 1]],
    ['finer than the cap', [1e-9, 1e-9]],
  ])('%s draws solid', (_label, pattern) => {
    expect(dashPositions([0, 0, 0, 1, 0, 0, 1, 1, 0], false, pattern)).toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0]);
  });
});
