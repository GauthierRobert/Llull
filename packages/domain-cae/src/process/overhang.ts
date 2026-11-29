/**
 * Downskin (overhang) angle numerics of PHY-16 TR-PRC-30, pure and identical for tessellated facets and exact planar faces.
 * The downskin angle of a downward-facing surface is its angle to the build plate: alpha = angle(n, -b) in [0, 90), 0 = a horizontal ceiling,
 * 90 = a vertical wall (a surface with n.b >= 0 is not downskin). It is computed with atan2(|n x b|, -n.b), which keeps the 1e-6 degree
 * accuracy near the ceiling where acos loses half its digits.
 */

import type { Triangle } from '@core/geometry/triangles';
import type { Vec3 } from '@core/model/vectors';
import { cross3, dot3, len3 } from '@lib/vec3';

/** Angle tolerance (degrees) applied to band edges and the threshold, so a face at exactly 45 degrees is not split by rounding. */
export const ANGLE_EPS_DEG = 1e-9;

const DEG = 180 / Math.PI;

/** Reporting bands used when the caller gives none (degrees from the plate, 0 = ceiling): reporting only, never a pass / fail rule. */
export const DEFAULT_BANDS_DEG: readonly number[] = [0, 15, 30, 45, 60, 90];

/** Downskin angle in degrees of a unit normal `n` against the unit build direction `b`, or null when the surface is not downward-facing (n.b >= 0). */
export function downskinAngleDeg(normal: Vec3, build: Vec3): number | null {
  const d = dot3(normal, build);
  if (d >= 0) return null;
  return Math.atan2(len3(cross3(normal, build)), -d) * DEG;
}

/** One group of facets (a B-rep face, or a set of facets sharing a normal) with its area-weighted downskin statistics. */
export interface OverhangFace {
  readonly id: string;
  readonly surface: string;
  /** Total area of the group (downskin or not). */
  readonly area: number;
  /** Area of the downward-facing part. */
  readonly downskinArea: number;
  readonly facets: number;
  readonly minDeg: number;
  readonly maxDeg: number;
  readonly meanDeg: number;
  /** Downskin area with angle < the threshold (0 without a threshold). */
  readonly belowThresholdArea: number;
}

export interface BandArea {
  readonly fromDeg: number;
  readonly toDeg: number;
  readonly area: number;
}

/** A weighted sample: `area` at downskin angle `angleDeg` (null = not downward-facing). */
export interface AngleSample {
  readonly area: number;
  readonly angleDeg: number | null;
}

/** Statistics of the samples of one group; null when none is downward-facing. */
export function faceStatistics(
  id: string,
  surface: string,
  samples: readonly AngleSample[],
  thresholdDeg: number | undefined,
): OverhangFace | null {
  let area = 0;
  let down = 0;
  let weighted = 0;
  let facets = 0;
  let below = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    area += sample.area;
    if (sample.angleDeg === null) continue;
    const angle = sample.angleDeg;
    down += sample.area;
    weighted += sample.area * angle;
    facets++;
    min = Math.min(min, angle);
    max = Math.max(max, angle);
    if (thresholdDeg !== undefined && angle < thresholdDeg - ANGLE_EPS_DEG) below += sample.area;
  }
  if (facets === 0 || !(down > 0)) return null;
  return { id, surface, area, downskinArea: down, facets, minDeg: min, maxDeg: max, meanDeg: weighted / down, belowThresholdArea: below };
}

/**
 * Area per band `[edges[k], edges[k+1])` (the last band also holds its upper edge) of the downward-facing samples.
 * @invariant edges strictly increasing from 0 to 90 (checked by the caller); an angle within ANGLE_EPS_DEG below an edge belongs to the band above it
 */
export function bandAreas(samples: readonly AngleSample[], edges: readonly number[]): BandArea[] {
  const areas = edges.slice(1).map((to, k): BandArea => ({ fromDeg: edges[k] ?? 0, toDeg: to, area: 0 }));
  const sums = areas.map(() => 0);
  for (const { area, angleDeg } of samples) {
    if (angleDeg === null) continue;
    let k = areas.length - 1;
    while (k > 0 && angleDeg < (edges[k] ?? 0) - ANGLE_EPS_DEG) k--;
    sums[k] = (sums[k] ?? 0) + area;
  }
  return areas.map((band, k) => ({ ...band, area: sums[k] ?? 0 }));
}

/** True when `edges` is a strictly increasing list of at least two angles starting at 0 and ending at 90 degrees. */
export const bandsValid = (edges: readonly number[]): boolean =>
  edges.length >= 2 &&
  edges[0] === 0 &&
  edges[edges.length - 1] === 90 &&
  edges.every((edge, k) => Number.isFinite(edge) && (k === 0 || edge > (edges[k - 1] ?? 0)));

/** Area-weighted samples of tessellated triangles: area = |cross|/2 and the angle of the facet normal; degenerate facets are dropped. */
export function triangleSamples(triangles: Iterable<Triangle>, build: Vec3): { sample: AngleSample; normal: Vec3 }[] {
  const out: { sample: AngleSample; normal: Vec3 }[] = [];
  for (const [a, b, c] of triangles) {
    const n = cross3([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const length = len3(n);
    if (!(length > 0)) continue;
    const normal: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
    out.push({ sample: { area: length / 2, angleDeg: downskinAngleDeg(normal, build) }, normal });
  }
  return out;
}
