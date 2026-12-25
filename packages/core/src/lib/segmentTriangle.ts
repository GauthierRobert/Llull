/** Segment-triangle intersection (Moller-Trumbore), used by the view-factor obstruction test (closed triangle) and the mesh self-intersection test (open triangle). */

import type { Vec3 } from '../model/vectors';
import { cross3, dot3, sub3 } from './vec3';
import { pow } from './pow';

const EPSILON = 1e-12;
const END_MARGIN = 1e-9;
/** Barycentric slack of the closed triangle: a point on an edge shared by two triangles belongs to both. */
const EDGE_SLACK = 1e-12;

function pierces(start: Vec3, end: Vec3, corners: readonly [Vec3, Vec3, Vec3], closed: boolean): boolean {
  const [a, b, c] = corners;
  const direction = sub3(end, start);
  const edge1 = sub3(b, a);
  const edge2 = sub3(c, a);
  const p = cross3(direction, edge2);
  const determinant = dot3(edge1, p);
  if (Math.abs(determinant) < EPSILON * pow(dot3(direction, direction), 0.5) * pow(dot3(edge1, edge1), 0.5)) return false;
  const offset = sub3(start, a);
  const u = dot3(offset, p) / determinant;
  if (closed ? u < -EDGE_SLACK || u > 1 + EDGE_SLACK : u <= 0 || u >= 1) return false;
  const q = cross3(offset, edge1);
  const v = dot3(direction, q) / determinant;
  if (closed ? v < -EDGE_SLACK || u + v > 1 + EDGE_SLACK : v <= 0 || u + v >= 1) return false;
  const t = dot3(edge2, q) / determinant;
  return t > END_MARGIN && t < 1 - END_MARGIN;
}

/** True when the open segment from `start` to `end` crosses the interior of triangle `corners` (grazing and end contacts do not count). */
export const segmentHitsTriangle = (start: Vec3, end: Vec3, corners: readonly [Vec3, Vec3, Vec3]): boolean =>
  pierces(start, end, corners, false);

/** As `segmentHitsTriangle`, but a crossing on an edge or a corner counts: a triangulated opaque polygon has no gap along its inner edges. */
export const segmentBlockedByTriangle = (start: Vec3, end: Vec3, corners: readonly [Vec3, Vec3, Vec3]): boolean =>
  pierces(start, end, corners, true);
