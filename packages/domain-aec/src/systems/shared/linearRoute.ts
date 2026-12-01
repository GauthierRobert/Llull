/**
 * Linear-route kernel (TR-S3P-01 / TR-HVC-01): the pure vector core shared by every run that is a polyline of straight legs (piping, cable containment,
 * ducts): compass directions, leg walk from a start point, collinear merge, turn detection (angle and plane), polyline length. Document units; no document access.
 * @invariant pure; a zero direction or non-positive leg length is reported, never thrown
 */

import type { Vec3 } from '@core/model/vectors';
import { maxOf } from '@lib/arrayExtrema';
import { add3, cross3, dot3, len3, scale3, sub3 } from '@lib/vec3';

export const COMPASS_NAMES = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'] as const;
export type Compass = (typeof COMPASS_NAMES)[number];

const COMPASS_VECTORS: Readonly<Record<Compass, Vec3>> = {
  '+X': [1, 0, 0],
  '-X': [-1, 0, 0],
  '+Y': [0, 1, 0],
  '-Y': [0, -1, 0],
  '+Z': [0, 0, 1],
  '-Z': [0, 0, -1],
};

/** Geometric tolerance for coordinates of the given magnitude (1e-6 x max(1, |coordinates|)). */
export const epsilonFor = (...points: readonly Vec3[]): number => 1e-6 * Math.max(1, maxOf(points.flatMap((p) => p.map(Math.abs))));

export const unitVector = (v: Vec3): Vec3 => {
  const length = len3(v);
  return length > 0 ? scale3(v, 1 / length) : [0, 0, 0];
};

/** Compass name of an axis-aligned unit vector, else the vector itself. */
export function directionLabel(u: Vec3): Compass | Vec3 {
  const hit = COMPASS_NAMES.find((name) => {
    const v = COMPASS_VECTORS[name];
    return Math.abs(u[0] - v[0]) < 1e-9 && Math.abs(u[1] - v[1]) < 1e-9 && Math.abs(u[2] - v[2]) < 1e-9;
  });
  return hit ?? u;
}

/** Angle between two unit vectors, degrees. */
export const angleBetweenDeg = (a: Vec3, b: Vec3): number => (Math.acos(Math.max(-1, Math.min(1, dot3(a, b)))) * 180) / Math.PI;

/** Unit vector of a compass name or an arbitrary direction (a zero vector stays zero). */
export const legVector = (direction: Compass | Vec3): Vec3 =>
  typeof direction === 'string' ? COMPASS_VECTORS[direction] : unitVector(direction);

/** Indices of the points that stay when collinear interior points are merged away (first and last always stay; a point stays unless both its legs point the same way). */
export function keptIndices(points: readonly Vec3[]): number[] {
  const kept = [0];
  for (let i = 1; i < points.length - 1; i++) {
    const before = unitVector(sub3(points[i] as Vec3, points[kept.at(-1) as number] as Vec3));
    const after = unitVector(sub3(points[i + 1] as Vec3, points[i] as Vec3));
    const straight = len3(cross3(before, after)) < 1e-9 && dot3(before, after) > 0;
    if (!straight) kept.push(i);
  }
  if (points.length > 1) kept.push(points.length - 1);
  return kept;
}

export interface LinearLegInput {
  readonly direction: Compass | Vec3;
  /** Along the direction, document units; must be > 0. */
  readonly length: number;
}

export type LegWalk =
  | { readonly ok: true; readonly points: Vec3[] }
  | { readonly ok: false; readonly leg: number; readonly reason: string };

/** The points of the polyline that starts at `start` and follows `legs` (collinear legs are kept as given). */
export function walkLegs(start: Vec3, legs: readonly LinearLegInput[]): LegWalk {
  const points: Vec3[] = [start];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i] as LinearLegInput;
    const direction = legVector(leg.direction);
    if (!(len3(direction) > 0)) return { ok: false, leg: i, reason: `leg ${i} has a zero direction vector` };
    if (!(leg.length > epsilonFor(start, points.at(-1) as Vec3)))
      return { ok: false, leg: i, reason: `leg ${i} has length ${leg.length}: it must be longer than zero` };
    points.push(add3(points.at(-1) as Vec3, scale3(direction, leg.length)));
  }
  return { ok: true, points };
}

/** Total length of the polyline through `points`. */
export function polylineLength(points: readonly Vec3[]): number {
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) total += len3(sub3(points[i + 1] as Vec3, points[i] as Vec3));
  return total;
}

export type TurnPlane = 'horizontal' | 'vertical' | 'oblique';

export interface Turn {
  /** Index of the interior point in the polyline. */
  readonly index: number;
  readonly point: Vec3;
  /** Direction change at the point, degrees in (0, 180]. */
  readonly angleDeg: number;
  /** `horizontal`: both legs lie in one horizontal plane; `vertical`: they lie in one vertical plane; else `oblique`. */
  readonly plane: TurnPlane;
  /** Unit direction of the leg before and after the point. */
  readonly before: Vec3;
  readonly after: Vec3;
}

/** The turns of a polyline whose legs have no collinear neighbours (a straight-through point is not a turn). */
export function turnsOf(points: readonly Vec3[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const before = unitVector(sub3(points[i] as Vec3, points[i - 1] as Vec3));
    const after = unitVector(sub3(points[i + 1] as Vec3, points[i] as Vec3));
    const angleDeg = angleBetweenDeg(before, after);
    if (!(angleDeg > 1e-6)) continue;
    const normal = unitVector(cross3(before, after));
    const plane: TurnPlane =
      len3(normal) === 0 ? 'vertical' : Math.abs(normal[2]) > 1 - 1e-9 ? 'horizontal' : Math.abs(normal[2]) < 1e-9 ? 'vertical' : 'oblique';
    turns.push({ index: i, point: points[i] as Vec3, angleDeg, plane, before, after });
  }
  return turns;
}
