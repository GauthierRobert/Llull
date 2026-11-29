/** Triangles of one USD polygon face: a convex face is fanned, a concave one (or one with collinear runs) is ear-clipped in its best-fit plane. */

import { triangulatePolygon } from '../../../lib/triangulate';
import { maxOf } from '../../../lib/arrayExtrema';
import type { Point2 } from '../../../lib/polygon';

/** Faces with more corners than this are fanned (ear clipping is O(n^2)). */
const MAX_CLIPPED_CORNERS = 512;

export interface FaceTriangles {
  /** Corner-index triples (indices into the face's corner list, counter-clockwise about the Newell normal). */
  readonly triangles: ReadonlyArray<readonly [number, number, number]>;
  /** `degenerate`: no area, no triangles. `fan`: ear clipping did not cover the face, it was fanned instead. `clipped` / `convex`: exact. */
  readonly kind: 'convex' | 'clipped' | 'fan' | 'degenerate';
}

type Vec = readonly [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const fan = (n: number): Array<[number, number, number]> => Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2]);

/** Newell normal (twice the area vector) of the corner loop. */
function newell(points: readonly number[], n: number): Vec {
  let [x, y, z] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [ax, ay, az, bx, by, bz] = [
      points[i * 3] ?? 0,
      points[i * 3 + 1] ?? 0,
      points[i * 3 + 2] ?? 0,
      points[j * 3] ?? 0,
      points[j * 3 + 1] ?? 0,
      points[j * 3 + 2] ?? 0,
    ];
    x += (ay - by) * (az + bz);
    y += (az - bz) * (ax + bx);
    z += (ax - bx) * (ay + by);
  }
  return [x, y, z];
}

/**
 * Triangles of the polygon whose `n >= 3` corners are `points` (flat xyz, in face order). A corner list that is a strictly convex polygon in its plane is
 * fanned from corner 0 (the cheap, common case); anything else is projected to the plane of its Newell normal and ear-clipped, and a face the clipper
 * cannot cover exactly (self-intersecting) is fanned with kind `fan`. A zero-area face yields no triangles (`degenerate`).
 */
export function triangulateFace(points: readonly number[], n: number): FaceTriangles {
  const normal = newell(points, n);
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(length > 0) || !Number.isFinite(length)) return { triangles: [], kind: 'degenerate' };
  const unit: Vec = [normal[0] / length, normal[1] / length, normal[2] / length];
  const at = (i: number): Vec => [points[i * 3] ?? 0, points[i * 3 + 1] ?? 0, points[i * 3 + 2] ?? 0];
  // an in-plane basis (u, v, unit) that is right-handed, so a polygon counter-clockwise about `unit` is counter-clockwise in (u, v)
  const [ax, ay, az] = [Math.abs(unit[0]), Math.abs(unit[1]), Math.abs(unit[2])];
  const axis: Vec = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const uRaw = cross(unit, axis);
  const uLength = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
  const u: Vec = [uRaw[0] / uLength, uRaw[1] / uLength, uRaw[2] / uLength];
  const v = cross(unit, u);
  const flat: Point2[] = [];
  for (let i = 0; i < n; i++) flat.push([dot(at(i), u), dot(at(i), v)]);
  const scale = Math.max(maxOf(flat.map((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])))), 1e-300);
  let convex = true;
  for (let i = 0; i < n && convex; i++) {
    const [a, b, c] = [flat[i], flat[(i + 1) % n], flat[(i + 2) % n]] as [Point2, Point2, Point2];
    const turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (!(turn > 1e-9 * scale * scale)) convex = false;
  }
  if (convex) return { triangles: fan(n), kind: 'convex' };
  if (n > MAX_CLIPPED_CORNERS) return { triangles: fan(n), kind: 'fan' };
  const clipped = triangulatePolygon(flat);
  // vertex i of `flat` is vertex i of the result: the ring is already counter-clockwise, so the clipper does not reorder it
  if (!clipped.complete || clipped.triangles.length === 0) return { triangles: fan(n), kind: 'fan' };
  return { triangles: clipped.triangles, kind: 'clipped' };
}
