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
const ANGLE_EPS_DEG = 1e-9;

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
  /** Height of the facet / face centre along the unit build direction (document units), when known: the plate test needs it. */
  readonly level?: number;
}

/** The build plate: its top height along the unit build direction and the tolerance of "lies on it" (document units). */
export interface PlateLevel {
  readonly height: number;
  readonly tolerance: number;
  /** Lowest facet / face level of the whole part along b: only the part's bottom can rest on the plate. */
  readonly lowest: number;
}

/** A horizontal ceiling is within this many degrees of 0 (the planar accuracy of TR-PRC-30). */
const HORIZONTAL_DEG = 1e-6;

/**
 * Moves the facets that lie flat on the plate out of the downskin samples: a horizontal downward facet whose level is within the tolerance of the plate top AND of the part's lowest level rests on the plate
 * and needs no support (a bridge or cavity ceiling is never at the part's bottom). The plate is assumed to cover the footprint of the part. Returns the remaining samples (the plate facets become non-downward) and the plate area.
 */
export function separatePlate(
  samples: readonly AngleSample[],
  plate: PlateLevel | undefined,
): { samples: readonly AngleSample[]; onPlateArea: number } {
  if (plate === undefined) return { samples, onPlateArea: 0 };
  let onPlateArea = 0;
  const kept = samples.map((sample): AngleSample => {
    const flat = sample.angleDeg !== null && sample.angleDeg < HORIZONTAL_DEG;
    if (!flat || sample.level === undefined) return sample;
    if (Math.abs(sample.level - plate.height) > plate.tolerance || sample.level > plate.lowest + plate.tolerance) return sample;
    onPlateArea += sample.area;
    return { area: sample.area, angleDeg: null };
  });
  return { samples: kept, onPlateArea };
}

/** Problem text of the band edges and the threshold (shared by check_am_overhang and process_report), with the parameter path, or null. */
export function overhangInputProblem(
  edges: readonly number[],
  rule: { readonly downskinDeg: number; readonly source: string } | undefined,
): { readonly path: 'bandsDeg' | 'threshold'; readonly message: string } | null {
  if (!bandsValid(edges)) return { path: 'bandsDeg', message: 'bandsDeg must be strictly increasing, start at 0 and end at 90' };
  if (rule !== undefined && (!(rule.downskinDeg > 0) || rule.downskinDeg > 90 || rule.source.trim() === ''))
    return { path: 'threshold', message: 'threshold needs downskinDeg in (0, 90] and a non-blank source' };
  return null;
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

/** Consecutive (from, to) pairs of the band edges. */
const edgePairs = (edges: readonly number[]): [number, number][] => {
  const pairs: [number, number][] = [];
  let previous: number | null = null;
  for (const edge of edges) {
    if (previous !== null) pairs.push([previous, edge]);
    previous = edge;
  }
  return pairs;
};

/**
 * Area per band `[edges[k], edges[k+1])` (the last band also holds its upper edge) of the downward-facing samples.
 * @invariant edges strictly increasing from 0 to 90 (checked by the caller); an angle within ANGLE_EPS_DEG below an edge belongs to the band above it
 */
export function bandAreas(samples: readonly AngleSample[], edges: readonly number[]): BandArea[] {
  const bands = edgePairs(edges).map(([fromDeg, toDeg]) => ({ fromDeg, toDeg, area: 0 }));
  for (const { area, angleDeg } of samples) {
    if (angleDeg === null) continue;
    const band = [...bands].reverse().find((candidate) => angleDeg >= candidate.fromDeg - ANGLE_EPS_DEG) ?? bands[0];
    if (band !== undefined) band.area += area;
  }
  return bands;
}

/** True when `edges` is a strictly increasing list of at least two angles starting at 0 and ending at 90 degrees. */
const bandsValid = (edges: readonly number[]): boolean =>
  edges.length >= 2 &&
  edges.every((edge) => Number.isFinite(edge)) &&
  edges.at(0) === 0 &&
  edges.at(-1) === 90 &&
  edgePairs(edges).every(([from, to]) => to > from);

/** Area-weighted samples of tessellated triangles: area = |cross|/2 and the angle of the facet normal; degenerate facets are dropped. */
export function triangleSamples(triangles: Iterable<Triangle>, build: Vec3): { sample: AngleSample; normal: Vec3 }[] {
  const out: { sample: AngleSample; normal: Vec3 }[] = [];
  for (const [a, b, c] of triangles) {
    const n = cross3([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const length = len3(n);
    if (!(length > 0)) continue;
    const normal: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
    const centre: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    out.push({ sample: { area: length / 2, angleDeg: downskinAngleDeg(normal, build), level: dot3(centre, build) }, normal });
  }
  return out;
}
