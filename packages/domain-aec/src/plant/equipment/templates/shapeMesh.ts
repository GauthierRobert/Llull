/** The surface of an imported shape as an equipment body: its world triangles welded into an indexed mesh in the equipment frame (document units). */

import type { Vec3 } from '@core/model/vectors';
import type { Triangle } from '@core/geometry/triangles';
import type { AssemblyMesh } from '../plantData';

/** Most triangles kept as a body (a heavier shape falls back to its bounding box envelope, named in the summary). */
export const MAX_BODY_TRIANGLES = 20000;

/**
 * Welds `triangles` (vertices closer than 1e-6 share an index) into a mesh whose positions are `toFrame(vertex)`; null when there is none, a vertex is not finite,
 * or the shape has more than `MAX_BODY_TRIANGLES` triangles.
 * @invariant degenerate triangles (two equal indices) are dropped
 */
export function frameMesh(triangles: readonly Triangle[], toFrame: (vertex: Vec3) => Vec3): AssemblyMesh | null {
  if (triangles.length === 0 || triangles.length > MAX_BODY_TRIANGLES) return null;
  const index = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const triangle of triangles) {
    const ids = triangle.map((vertex) => {
      if (!vertex.every(Number.isFinite)) return -1;
      const key = vertex.map((value) => Math.round(value * 1e6)).join(',');
      const found = index.get(key);
      if (found !== undefined) return found;
      const next = positions.length / 3;
      const local = toFrame(vertex);
      positions.push(local[0], local[1], local[2]);
      index.set(key, next);
      return next;
    });
    if (ids.some((id) => id < 0)) return null;
    const [a, b, c] = ids as [number, number, number];
    if (a !== b && b !== c && a !== c) indices.push(a, b, c);
  }
  return indices.length === 0 ? null : { positions, indices };
}
