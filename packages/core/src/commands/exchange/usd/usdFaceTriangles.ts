/** Triangles of one USD polygon face: a convex face is fanned, a concave one (or one with collinear runs) is ear-clipped in its best-fit plane. */

import { triangulatePolygon } from '../../../lib/triangulate';
import { maxOf } from '../../../lib/arrayExtrema';
import { signedArea, type Point2 } from '../../../lib/polygon';

/** Faces with more corners than this are fanned (ear clipping is O(n^2)). */
const MAX_CLIPPED_CORNERS = 512;

export interface FaceTriangles {
  /** Corner-index triples (indices into the face's corner list, counter-clockwise about the Newell normal when the face has one). */
  readonly triangles: ReadonlyArray<readonly [number, number, number]>;
  /**
   * `degenerate`: no area (collinear or repeated points), no triangles. `fan`: ear clipping did not cover the face (self-intersecting, or no net area), fanned.
   * `fan-large`: a concave face over MAX_CLIPPED_CORNERS corners, fanned. `clipped` / `convex`: exact.
   */
  readonly kind: 'convex' | 'clipped' | 'fan' | 'fan-large' | 'degenerate';
}

type Vec = readonly [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);

const fan = (n: number): Array<[number, number, number]> => Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2]);

/** Relative size under which a cross product counts as zero (against extent squared). */
const REL_EPS = 1e-12;

/** Newell normal (twice the area vector) of the corner loop. */
function newell(at: (i: number) => Vec, n: number): Vec {
  let [x, y, z] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [a, b] = [at(i), at((i + 1) % n)];
    x += (a[1] - b[1]) * (a[2] + b[2]);
    y += (a[2] - b[2]) * (a[0] + b[0]);
    z += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return [x, y, z];
}

/** True when the planar loop turns left at every corner and winds exactly once (a pentagram turns left everywhere but winds twice). */
function isConvex(flat: ReadonlyArray<Point2>, scale: number): boolean {
  const n = flat.length;
  let turning = 0;
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [flat[i], flat[(i + 1) % n], flat[(i + 2) % n]] as [Point2, Point2, Point2];
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    const turn = ux * vy - uy * vx;
    if (!(turn > REL_EPS * scale * scale)) return false;
    turning += Math.atan2(turn, ux * vx + uy * vy);
  }
  return Math.abs(turning - 2 * Math.PI) < 1e-6;
}

/**
 * Triangles of the polygon whose `n >= 3` corners are `points` (flat xyz, in face order). A strictly convex face is fanned from corner 0 (the cheap, common
 * case); anything else is projected to the plane of its Newell normal and ear-clipped. A face the clipper cannot cover exactly (self-intersecting, no net area)
 * is fanned (`fan`); a collinear or repeated-point face yields no triangles (`degenerate`).
 */
export function triangulateFace(points: readonly number[], n: number): FaceTriangles {
  if (points.length < n * 3) return { triangles: [], kind: 'degenerate' };
  const at = (i: number): Vec => [points[i * 3] as number, points[i * 3 + 1] as number, points[i * 3 + 2] as number];
  const corners = Array.from({ length: n }, (_, i) => at(i));
  const centre: Vec = [
    corners.reduce((sum, p) => sum + p[0], 0) / n,
    corners.reduce((sum, p) => sum + p[1], 0) / n,
    corners.reduce((sum, p) => sum + p[2], 0) / n,
  ];
  const offsets = corners.map((p) => minus(p, centre));
  const extent = maxOf(offsets.map((o) => Math.max(Math.abs(o[0]), Math.abs(o[1]), Math.abs(o[2]))));
  if (!(extent > 0) || !Number.isFinite(extent)) return { triangles: [], kind: 'degenerate' };
  const normal = newell((i) => offsets[i] as Vec, n);
  const length = norm(normal);
  if (!(length > REL_EPS * extent * extent)) {
    // no net area: collinear / repeated points have nothing to cover, a symmetric self-intersecting loop (bow-tie) does
    const origin = offsets[0] as Vec;
    const far = offsets.reduce((best, o) => (norm(minus(o, origin)) > norm(minus(best, origin)) ? o : best), origin);
    const spread = maxOf(offsets.map((o) => norm(cross(minus(o, origin), minus(far, origin)))));
    return spread > REL_EPS * extent * extent ? { triangles: fan(n), kind: 'fan' } : { triangles: [], kind: 'degenerate' };
  }
  const unit: Vec = [normal[0] / length, normal[1] / length, normal[2] / length];
  // an in-plane basis (u, v, unit) that is right-handed, so a polygon counter-clockwise about `unit` is counter-clockwise in (u, v)
  const axis: Vec =
    Math.abs(unit[0]) <= Math.abs(unit[1]) && Math.abs(unit[0]) <= Math.abs(unit[2])
      ? [1, 0, 0]
      : Math.abs(unit[1]) <= Math.abs(unit[2])
        ? [0, 1, 0]
        : [0, 0, 1];
  const uRaw = cross(unit, axis);
  const uLength = norm(uRaw);
  const u: Vec = [uRaw[0] / uLength, uRaw[1] / uLength, uRaw[2] / uLength];
  const v = cross(unit, u);
  const flat: Point2[] = offsets.map((o) => [dot(o, u), dot(o, v)]);
  if (isConvex(flat, extent)) return { triangles: fan(n), kind: 'convex' };
  if (n > MAX_CLIPPED_CORNERS) return { triangles: fan(n), kind: 'fan-large' };
  // vertex i of `flat` is vertex i of the result only when the ring is counter-clockwise (the clipper reverses a clockwise one)
  if (!(signedArea(flat) > 0)) return { triangles: fan(n), kind: 'fan' };
  const clipped = triangulatePolygon(flat);
  if (!clipped.complete || clipped.triangles.length === 0) return { triangles: fan(n), kind: 'fan' };
  return { triangles: clipped.triangles, kind: 'clipped' };
}
