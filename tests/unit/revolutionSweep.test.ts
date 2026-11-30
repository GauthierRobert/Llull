import { describe, it, expect } from 'vitest';
import { revolutionPolygons, revolutionTriangles } from '@core/geometry/revolution';
import { xy } from '../helpers/xy';

/** Clockwise in (radial, axial): the winding whose faces point outward (a counter-clockwise profile is reversed by the tessellation). */
const profile: Array<readonly [number, number]> = [
  [2, 1],
  [2, 0],
  [1, 0],
];

describe('revolutionPolygons', () => {
  it('full sweep: segments*n quads, no caps', () => {
    const polys = revolutionPolygons(profile, [0, 0, 1], 2 * Math.PI, 8);
    expect(polys).toHaveLength(8 * 3);
    expect(polys.every((p) => p.length === 4)).toBe(true);
  });
  it('partial sweep: adds reversed start cap and end cap, starts at +X', () => {
    const polys = revolutionPolygons(profile, [0, 0, 1], Math.PI, 4);
    expect(polys).toHaveLength(4 * 3 + 2);
    const start = polys[polys.length - 2]!;
    const end = polys[polys.length - 1]!;
    expect(start[start.length - 1]).toEqual([2, 0, 1]);
    expect(end[0]![0]).toBeCloseTo(-2);
    expect(end[0]![2]).toBeCloseTo(1);
  });
  it('Z axis frame: radial XY, axial Z; origin offsets vertices', () => {
    const [quad] = revolutionPolygons(xy(2, 6, 2, 5, 1, 5), [0, 0, 1], Math.PI / 2, 1, [10, 20, 30]);
    expect(quad![0]).toEqual([12, 20, 36]);
    expect(quad![3]![0]).toBeCloseTo(10);
    expect(quad![3]![1]).toBeCloseTo(22);
  });
  it('Y axis frame: radial XZ, axial Y', () => {
    // Same surface as the Z / X frames; the polygon is reversed (left-handed radial XZ frame) so it faces outward.
    const [quad] = revolutionPolygons(xy(2, 6, 2, 5, 1, 5), [0, 1, 0], Math.PI / 2, 1);
    expect(quad![3]).toEqual([2, 6, 0]);
    expect(quad![0]![1]).toBeCloseTo(6);
    expect(quad![0]![2]).toBeCloseTo(2);
  });
  it('X axis frame: radial YZ, axial X', () => {
    const [quad] = revolutionPolygons(xy(2, 6, 2, 5, 1, 5), [1, 0, 0], Math.PI / 2, 1);
    expect(quad![0]).toEqual([6, 2, 0]);
    expect(quad![3]![0]).toBeCloseTo(6);
    expect(quad![3]![2]).toBeCloseTo(2);
  });
  it('degenerate profile (<3 points) yields nothing', () => {
    expect(revolutionPolygons(xy(1, 0, 2, 0), [0, 0, 1], Math.PI, 4)).toEqual([]);
    expect(revolutionTriangles([[1, 0]], [0, 0, 1], Math.PI, 4)).toEqual([]);
  });
});

describe('revolutionTriangles', () => {
  it('fan-triangulates: 2 per quad, n-2 per cap', () => {
    expect(revolutionTriangles(profile, [0, 0, 1], 2 * Math.PI, 8)).toHaveLength(8 * 3 * 2);
    expect(revolutionTriangles(profile, [0, 0, 1], Math.PI, 4)).toHaveLength(4 * 3 * 2 + 2);
  });
});
