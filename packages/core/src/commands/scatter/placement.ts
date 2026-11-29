/** Rotation and scale of scattered members (RV1 RV-M8): Euler XYZ from the surface normal and the point's extra draws, and the scale buckets. */

import { INSTANCE_STRIDE } from '../../model/instanceArray';
import type { Vec3 } from '../../model/vectors';
import { eulerFromMat, matFromAxisAngle, mulMat3, type Mat3 } from '../../lib/axisRotation';
import type { SurfacePoints } from './surfaceSampler';

export type ScatterRotation = 'random_z' | 'align_normal' | 'none';

const TWO_PI = 2 * Math.PI;

/** Rotation taking +Z onto the unit `normal` by the shortest arc. */
function alignZ(normal: Vec3): Mat3 {
  const [nx, ny, nz] = normal;
  if (nz > 1 - 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (nz < -1 + 1e-12) return matFromAxisAngle([1, 0, 0], Math.PI);
  const length = Math.hypot(ny, nx);
  return matFromAxisAngle([-ny / length, nx / length, 0], Math.acos(nz));
}

/**
 * Euler XYZ rotation of one member: `none` zero; `random_z` a turn about Z by `turn` of a full circle; `align_normal` +Z on `normal`, then that turn about the member's own Z.
 * @invariant a pure function of its arguments
 */
export function memberRotation(mode: ScatterRotation, normal: Vec3, turn: number): Vec3 {
  if (mode === 'none') return [0, 0, 0];
  if (mode === 'random_z') return [0, 0, turn * TWO_PI];
  return eulerFromMat(mulMat3(alignZ(normal), matFromAxisAngle([0, 0, 1], turn * TWO_PI)));
}

export interface ScaleBuckets {
  readonly count: number;
  /** Uniform scale of bucket `b`: the middle of its slice of [min, max]. */
  readonly scaleOf: (bucket: number) => number;
  /** Bucket of a uniform draw `u` in [0, 1). */
  readonly bucketOf: (u: number) => number;
}

/** `buckets` equal slices of the scale range (one bucket at scale 1 without a range). */
export function scaleBuckets(range: readonly [number, number] | undefined, buckets: number | undefined): ScaleBuckets {
  if (range === undefined || range[0] === range[1]) return { count: 1, scaleOf: () => range?.[0] ?? 1, bucketOf: () => 0 };
  const count = buckets ?? 4;
  const [min, max] = range;
  return {
    count,
    scaleOf: (bucket) => min + ((max - min) * (bucket + 0.5)) / count,
    bucketOf: (u) => Math.min(count - 1, Math.floor(u * count)),
  };
}

/** One transform table per bucket (`INSTANCE_STRIDE` floats per member, in draw order); a bucket nobody fell into has an empty table. */
export function bucketTables(points: SurfacePoints, mode: ScatterRotation, buckets: ScaleBuckets): Float64Array[] {
  const members: number[][] = Array.from({ length: buckets.count }, () => []);
  for (let i = 0; i < points.count; i += 1) members[buckets.bucketOf(points.extras[i * 2] as number)]?.push(i);
  return members.map((indices) => {
    const table = new Float64Array(indices.length * INSTANCE_STRIDE);
    indices.forEach((point, slot) => {
      const at = slot * INSTANCE_STRIDE;
      const normal: Vec3 = [
        points.normals[point * 3] as number,
        points.normals[point * 3 + 1] as number,
        points.normals[point * 3 + 2] as number,
      ];
      const rotation = memberRotation(mode, normal, points.extras[point * 2 + 1] as number);
      [table[at], table[at + 1], table[at + 2]] = [
        points.positions[point * 3] as number,
        points.positions[point * 3 + 1] as number,
        points.positions[point * 3 + 2] as number,
      ];
      [table[at + 3], table[at + 4], table[at + 5]] = rotation;
    });
    return table;
  });
}
