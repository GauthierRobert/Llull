import { describe, expect, it } from 'vitest';
import { OccluderBvh, type ProjectedTriangle } from '@core/geometry/occluderBvh';
import type { Vec2, Vec3 } from '@core/model/vectors';

function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function triangle(a: Vec2, b: Vec2, c: Vec2, depths: Vec3): ProjectedTriangle {
  const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  return { a, b, c, depths, area2, maxDepth: Math.max(...depths) };
}

/** The reference: the same per-triangle test over every triangle. */
function coversByScan(triangles: ProjectedTriangle[], [x, y]: Vec2, depth: number, tolerance: number, cutDepth: number): boolean {
  return triangles.some(({ a, b, c, area2, depths }) => {
    const wa = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / area2;
    const wb = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / area2;
    const wc = 1 - wa - wb;
    if (!(wa > 1e-5 && wb > 1e-5 && wc > 1e-5)) return false;
    const faceDepth = wa * depths[0] + wb * depths[1] + wc * depths[2];
    return faceDepth > depth + tolerance && faceDepth <= cutDepth + tolerance;
  });
}

describe('occluder BVH', () => {
  it('answers exactly what a scan of every triangle answers, under a huge ground triangle and a cut', () => {
    const random = sequence(3);
    const triangles: ProjectedTriangle[] = [triangle([-5000, -5000], [5000, -5000], [0, 5000], [-10, -10, -10])];
    for (let i = 0; i < 600; i++) {
      const [x, y, size] = [random() * 100, random() * 100, 1 + random() * 20];
      const depth = random() * 30;
      triangles.push(
        triangle(
          [x, y],
          [x + size, y + random() * size],
          [x + random() * size, y + size],
          [depth, depth + random() * 5, depth - random() * 5],
        ),
      );
    }
    const bvh = new OccluderBvh(triangles);
    for (let i = 0; i < 3000; i++) {
      const point: Vec2 = [random() * 130 - 10, random() * 130 - 10];
      const depth = random() * 40 - 15;
      const cutDepth = i % 3 === 0 ? 20 : Infinity;
      expect(bvh.covers(point, depth, 1e-6, cutDepth)).toBe(coversByScan(triangles, point, depth, 1e-6, cutDepth));
    }
  });

  it('covers nothing without triangles, and splits triangles that share one centre', () => {
    expect(new OccluderBvh([]).covers([0, 0], 0, 1e-6, Infinity)).toBe(false);
    const stacked = Array.from({ length: 9 }, (_, i) => triangle([0, 0], [3, 0], [0, 3], [i, i, i]));
    const bvh = new OccluderBvh(stacked);
    expect(bvh.covers([1, 1], 7.5, 1e-6, Infinity)).toBe(true);
    expect(bvh.covers([1, 1], 8.5, 1e-6, Infinity)).toBe(false);
    expect(bvh.covers([1, 1], 2.5, 1e-6, 2)).toBe(false);
  });
});
