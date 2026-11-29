/**
 * Seeded point sampling on triangle surfaces (RV1 RV-M8 scatter): area-weighted triangle choice, uniform barycentric points, optional slope
 * limit against +Z and Poisson-disk rejection on a hash grid. Pure; the draw order per candidate is fixed, so a seed gives bit-identical points.
 */

import type { Triangle } from '../../geometry/triangles';
import type { Vec3 } from '../../model/vectors';
import { createSeededRandom } from '../../lib/seededRandom';

/** Triangles kept for sampling: non-degenerate and within the slope limit, with their cumulative area. */
export interface SamplingSurface {
  readonly triangles: readonly Triangle[];
  /** Unit outward normals, one per kept triangle. */
  readonly normals: readonly Vec3[];
  /** Running sum of the areas: `cumulative[i]` is the area of triangles 0..i. */
  readonly cumulative: Float64Array;
  readonly totalArea: number;
}

/** Surface of the triangles whose normal is at most `maxSlopeDeg` from +Z (all of them when undefined). @invariant zero-area triangles are dropped */
export function samplingSurface(triangles: readonly Triangle[], maxSlopeDeg: number | undefined): SamplingSurface {
  const minCos = maxSlopeDeg === undefined ? -2 : Math.cos((maxSlopeDeg * Math.PI) / 180);
  const kept: Triangle[] = [];
  const normals: Vec3[] = [];
  const running: number[] = [];
  let total = 0;
  for (const triangle of triangles) {
    const [a, b, c] = triangle;
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(n[0], n[1], n[2]);
    if (!(length > 1e-12) || !Number.isFinite(length)) continue;
    const unit: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
    if (unit[2] < minCos - 1e-12) continue;
    total += length / 2;
    kept.push(triangle);
    normals.push(unit);
    running.push(total);
  }
  return { triangles: kept, normals, cumulative: Float64Array.from(running), totalArea: total };
}

export interface SurfacePoints {
  /** x y z per point. */
  readonly positions: Float64Array;
  /** Unit normal of the triangle each point lies on, x y z per point. */
  readonly normals: Float64Array;
  /** Two uniform numbers in [0, 1) per accepted point (scale, rotation), drawn after acceptance. */
  readonly extras: Float64Array;
  readonly count: number;
  readonly attempts: number;
}

/** Accepted candidates tried per requested point before sampling gives up (Poisson-disk rejection only). */
export const ATTEMPTS_PER_POINT = 30;
/** Total candidate draws of one Poisson-disk run, whatever `want` is (a 4M request with a large minDistance cannot spin). */
export const MAX_TOTAL_ATTEMPTS = 3_000_000;

const cellKey = (ix: number, iy: number, iz: number): number => Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791);

/**
 * Up to `want` points on `surface`; with `minDistance` no two are closer than it (candidates are rejected, at most `min(ATTEMPTS_PER_POINT * want, MAX_TOTAL_ATTEMPTS)` tried).
 * @invariant points come in draw order; without `minDistance` exactly `want` points; deterministic in (surface, want, minDistance, seed)
 */
export function samplePoints(surface: SamplingSurface, want: number, seed: number, minDistance: number | undefined): SurfacePoints {
  const random = createSeededRandom(seed);
  const positions = new Float64Array(want * 3);
  const normals = new Float64Array(want * 3);
  const extras = new Float64Array(want * 2);
  const grid = new Map<number, number[]>();
  const minSq = minDistance === undefined ? 0 : minDistance * minDistance;
  const maxAttempts = minDistance === undefined ? want : Math.min(want * ATTEMPTS_PER_POINT, MAX_TOTAL_ATTEMPTS);
  const last = surface.cumulative.length - 1;
  let count = 0;
  let attempts = 0;
  const tooClose = (x: number, y: number, z: number): boolean => {
    const [ix, iy, iz] = [
      Math.floor(x / (minDistance as number)),
      Math.floor(y / (minDistance as number)),
      Math.floor(z / (minDistance as number)),
    ];
    for (let dx = -1; dx <= 1; dx += 1)
      for (let dy = -1; dy <= 1; dy += 1)
        for (let dz = -1; dz <= 1; dz += 1)
          for (const other of grid.get(cellKey(ix + dx, iy + dy, iz + dz)) ?? []) {
            const [ex, ey, ez] = [
              (positions[other * 3] as number) - x,
              (positions[other * 3 + 1] as number) - y,
              (positions[other * 3 + 2] as number) - z,
            ];
            if (ex * ex + ey * ey + ez * ez < minSq) return true;
          }
    return false;
  };
  while (count < want && attempts < maxAttempts) {
    attempts += 1;
    const pick = random.next() * surface.totalArea;
    let [lo, hi] = [0, last];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((surface.cumulative[mid] as number) > pick) hi = mid;
      else lo = mid + 1;
    }
    const [a, b, c] = surface.triangles[lo] as Triangle;
    const root = Math.sqrt(random.next());
    const v = random.next();
    const [wa, wb, wc] = [1 - root, root * (1 - v), root * v];
    const [x, y, z] = [wa * a[0] + wb * b[0] + wc * c[0], wa * a[1] + wb * b[1] + wc * c[1], wa * a[2] + wb * b[2] + wc * c[2]];
    if (minDistance !== undefined) {
      if (tooClose(x, y, z)) continue;
      const key = cellKey(Math.floor(x / minDistance), Math.floor(y / minDistance), Math.floor(z / minDistance));
      const cell = grid.get(key);
      if (cell === undefined) grid.set(key, [count]);
      else cell.push(count);
    }
    const normal = surface.normals[lo] as Vec3;
    [positions[count * 3], positions[count * 3 + 1], positions[count * 3 + 2]] = [x, y, z];
    [normals[count * 3], normals[count * 3 + 1], normals[count * 3 + 2]] = normal;
    [extras[count * 2], extras[count * 2 + 1]] = [random.next(), random.next()];
    count += 1;
  }
  return { positions, normals, extras, count, attempts };
}
