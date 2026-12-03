/** Pure geometry of the penetration finder: a service centreline segment against an oriented box or a plan-polygon plate, section outlines and their plan hull. mm, world axes. */

import type { Vec2, Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3, sub3 } from '@lib/vec3';
import { pointInPolygon } from '@lib/polygon';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';

/** Shortest through-length (mm) that counts as a crossing. */
export const MIN_THROUGH_MM = 1e-3;

export type Interval = readonly [number, number];

/** Parameters [t0, t1] (0..1 along a -> b) of the part of the segment inside `box`, or null. */
export function segmentInBox(a: Vec3, b: Vec3, box: OrientedBox): Interval | null {
  const delta = sub3(b, a);
  const offset = sub3(a, box.center);
  let [t0, t1] = [0, 1];
  for (let index = 0; index < 3; index++) {
    const axis = box.axes[index] as Vec3;
    const half = box.half[index] as number;
    const [p, d] = [dot3(offset, axis), dot3(delta, axis)];
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(p) > half) return null;
      continue;
    }
    const [ta, tb] = [(-half - p) / d, (half - p) / d];
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

/** Parameters of the part of the segment between the planes z = zBottom and z = zTop, or null. */
export function segmentInSlab(a: Vec3, b: Vec3, zBottom: number, zTop: number): Interval | null {
  const dz = b[2] - a[2];
  if (Math.abs(dz) < 1e-12) return a[2] >= zBottom && a[2] <= zTop ? [0, 1] : null;
  const [ta, tb] = [(zBottom - a[2]) / dz, (zTop - a[2]) / dz];
  const t0 = Math.max(0, Math.min(ta, tb));
  const t1 = Math.min(1, Math.max(ta, tb));
  return t0 > t1 ? null : [t0, t1];
}

export const pointAt = (a: Vec3, b: Vec3, t: number): Vec3 => add3(a, scale3(sub3(b, a), t));

/** Whether the (clipped) segment p0 -> p1 passes through the plan polygon: its ends or its middle lie inside. */
export function segmentInPolygon(p0: Vec3, p1: Vec3, polygon: readonly Vec2[]): boolean {
  const mid = pointAt(p0, p1, 0.5);
  return [p0, mid, p1].some((point) => pointInPolygon([point[0], point[1]], polygon));
}

/** Convex hull of plan points (monotone chain), counter-clockwise; fewer than 3 distinct points give the points themselves. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: Vec2, p: Vec2, q: Vec2): number => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const half = (input: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const point of input) {
      while (out.length >= 2 && cross(out[out.length - 2] as Vec2, out[out.length - 1] as Vec2, point) <= 0) out.pop();
      out.push(point);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

const ROUND_SIDES = 24;

/** Outline of a section in the plane spanned by `u` and `v` around `centre`, grown by `margin` on every side; a round section is a polygon circumscribing the circle when `circumscribe`. */
export function sectionOutline(
  centre: Vec3,
  u: Vec3,
  v: Vec3,
  shape: 'round' | 'rect',
  halfU: number,
  halfV: number,
  margin: number,
  circumscribe: boolean,
): Vec3[] {
  const at = (x: number, y: number): Vec3 => add3(centre, add3(scale3(u, x), scale3(v, y)));
  if (shape === 'rect') {
    const [hu, hv] = [halfU + margin, halfV + margin];
    return [at(hu, hv), at(-hu, hv), at(-hu, -hv), at(hu, -hv)];
  }
  const radius = (halfU + margin) / (circumscribe ? Math.cos(Math.PI / ROUND_SIDES) : 1);
  return Array.from({ length: ROUND_SIDES }, (_, k) => {
    const angle = (2 * Math.PI * k) / ROUND_SIDES;
    return at(radius * Math.cos(angle), radius * Math.sin(angle));
  });
}

/** Plan outline of the void of a straight service through a plate: hull of the section at entry and exit grown by `margin`. */
export function planFootprint(
  entry: Vec3,
  exit: Vec3,
  u: Vec3,
  v: Vec3,
  shape: 'round' | 'rect',
  halfU: number,
  halfV: number,
  margin: number,
  circumscribe: boolean,
): Vec2[] {
  const outline = [entry, exit].flatMap((end) => sectionOutline(end, u, v, shape, halfU, halfV, margin, circumscribe));
  return convexHull(outline.map((point): Vec2 => [point[0], point[1]]));
}
