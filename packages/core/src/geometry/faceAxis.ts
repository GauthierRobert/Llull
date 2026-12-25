/** The line a picked face turns about: the axis of a round face (hole, shaft), or the normal through the middle of a flat one. */

import { maxOf, minOf } from '../lib/arrayExtrema';
import type { Vec3 } from '../model/vectors';
import { add3, centroid3, cross3, dot3, len3, scale3, sub3 } from '../lib/vec3';
import type { Triangle } from './triangles';

export interface FaceAxis {
  readonly kind: 'round' | 'flat';
  /** On the axis, level with the middle of the face. */
  readonly point: Vec3;
  /** Unit direction, its largest component positive. */
  readonly direction: Vec3;
}

interface Facet {
  readonly centre: Vec3;
  readonly normal: Vec3;
  readonly area: number;
}

/** Sine of the angle under which two normals count as parallel (0.5 degrees). */
const PARALLEL = 0.0087;
/** How far a normal may lean along the axis of a round face: a cone or a ball has no single line of facets around it. */
const LEAN = 0.02;

function facetsOf(triangles: readonly Triangle[]): Facet[] {
  return triangles.flatMap((triangle) => {
    const doubled = cross3(sub3(triangle[1], triangle[0]), sub3(triangle[2], triangle[0]));
    const length = len3(doubled);
    return length > 0 ? [{ centre: centroid3(triangle), normal: scale3(doubled, 1 / length), area: length / 2 }] : [];
  });
}

function towardPositive(direction: Vec3): Vec3 {
  const main = direction.reduce((best, value) => (Math.abs(value) > Math.abs(best) + 1e-9 ? value : best), 0);
  const unit = scale3(direction, (main < 0 ? -1 : 1) / len3(direction));
  return [unit[0] + 0, unit[1] + 0, unit[2] + 0];
}

/** Where the lines through the facets along their normals meet, seen along `axis` (area-weighted least squares); null when they do not. */
function centreOf(facets: readonly Facet[], axis: Vec3, middle: Vec3): Vec3 | null {
  const u = facets[0]?.normal;
  if (u === undefined) return null;
  const v = cross3(axis, u);
  const sum = { xx: 0, xy: 0, yy: 0, bx: 0, by: 0 };
  for (const { centre, normal, area } of facets) {
    const from = sub3(centre, middle);
    const [px, py] = [dot3(from, u), dot3(from, v)];
    // (I - n nT) c = (I - n nT) p: the centre lies on the normal line of every facet
    const [nx, ny] = [dot3(normal, u), dot3(normal, v)];
    const [xx, xy, yy] = [area * (1 - nx * nx), -area * nx * ny, area * (1 - ny * ny)];
    sum.xx += xx;
    sum.xy += xy;
    sum.yy += yy;
    sum.bx += xx * px + xy * py;
    sum.by += xy * px + yy * py;
  }
  const det = sum.xx * sum.yy - sum.xy * sum.xy;
  if (!(det > 1e-9 * (sum.xx + sum.yy) * (sum.xx + sum.yy))) return null;
  const x = (sum.yy * sum.bx - sum.xy * sum.by) / det;
  const y = (sum.xx * sum.by - sum.xy * sum.bx) / det;
  return add3(middle, add3(scale3(u, x), scale3(v, y)));
}

/** @returns null for a face with no such line (a cone, a ball, a free-form face, no triangle) */
export function axisOfFace(triangles: readonly Triangle[]): FaceAxis | null {
  const facets = facetsOf(triangles);
  const [first] = facets;
  if (first === undefined) return null;
  const area = facets.reduce((sum, facet) => sum + facet.area, 0);
  const middle = facets.reduce<Vec3>((sum, facet) => add3(sum, scale3(facet.centre, facet.area / area)), [0, 0, 0]);
  const across = facets.reduce<Vec3>(
    (best, { normal }) => {
      const candidate = cross3(first.normal, normal);
      return len3(candidate) > len3(best) ? candidate : best;
    },
    [0, 0, 0],
  );
  if (len3(across) < PARALLEL) return { kind: 'flat', point: middle, direction: towardPositive(first.normal) };
  const axis = towardPositive(across);
  if (facets.some(({ normal }) => Math.abs(dot3(normal, axis)) > LEAN)) return null;
  const point = centreOf(facets, axis, middle);
  if (point === null) return null;
  // Every facet of a round face is as far from the axis as the others; a bent or free-form face is not.
  const radii = facets.map(({ centre, normal }) => Math.abs(dot3(sub3(centre, point), normal)));
  const [least, most] = [minOf(radii), maxOf(radii)];
  return most - least > 0.05 * most ? null : { kind: 'round', point, direction: axis };
}
