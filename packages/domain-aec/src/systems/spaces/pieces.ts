/**
 * Exact plan geometry of a space made of convex pieces (a path corridor = one rectangle per segment, a prism = the triangles of its polygon): penetration depth
 * against an axis-aligned rectangle, and "rectangle fully covered by the union" by subtracting each convex piece from the rectangle.
 * @invariant all functions are exact up to EPSILON_MM; pieces are convex with positive area, counter-clockwise
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import type { Vec2 } from '@core/model/vectors';
import { polygonArea } from '@lib/polygon';
import { triangulatePolygon } from '@lib/triangulate';

export type Piece = readonly Vec2[];

const EPSILON = 1e-6;
const AREA_EPSILON = 1e-6;

/** The corridor of a plan polyline: one rectangle of `width` per segment, extended by half the width at both ends (square caps), so bends leave no gap. */
export function corridorPieces(polyline: readonly Vec2[], width: number): Piece[] {
  const half = width / 2;
  const pieces: Piece[] = [];
  for (let index = 0; index + 1 < polyline.length; index += 1) {
    const [a, b] = [polyline[index] as Vec2, polyline[index + 1] as Vec2];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < EPSILON) continue;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const [nx, ny] = [-uy * half, ux * half];
    const [sx, sy] = [a[0] - ux * half, a[1] - uy * half];
    const [ex, ey] = [b[0] + ux * half, b[1] + uy * half];
    pieces.push([
      [sx - nx, sy - ny],
      [ex - nx, ey - ny],
      [ex + nx, ey + ny],
      [sx + nx, sy + ny],
    ]);
  }
  return pieces;
}

/** Counter-clockwise triangles of a simple polygon (empty when it cannot be triangulated). */
export function polygonPieces(polygon: readonly Vec2[]): Piece[] {
  const { vertices, triangles } = triangulatePolygon(polygon);
  return triangles
    .map(([i, j, k]): Piece => {
      const triangle: Piece = [vertices[i] as Vec2, vertices[j] as Vec2, vertices[k] as Vec2];
      return polygonArea(triangle) < 0 ? [triangle[0] as Vec2, triangle[2] as Vec2, triangle[1] as Vec2] : triangle;
    })
    .filter((triangle) => Math.abs(polygonArea(triangle)) > AREA_EPSILON);
}

export const rectangleOf = (min: readonly number[], max: readonly number[]): Piece => [
  [min[0] as number, min[1] as number],
  [max[0] as number, min[1] as number],
  [max[0] as number, max[1] as number],
  [min[0] as number, max[1] as number],
];

const edgeNormals = (piece: Piece): Vec2[] =>
  piece.map((point, index) => {
    const next = piece[(index + 1) % piece.length] as Vec2;
    const length = Math.hypot(next[0] - point[0], next[1] - point[1]) || 1;
    return [(next[1] - point[1]) / length, -(next[0] - point[0]) / length];
  });

const project = (piece: Piece, axis: Vec2): [number, number] => {
  const values = piece.map((point) => point[0] * axis[0] + point[1] * axis[1]);
  return [minOf(values), maxOf(values)];
};

/** Penetration depth of two convex pieces (separating-axis theorem): the smallest overlap over all edge normals; <= 0 when they do not overlap. */
export function penetrationDepth(a: Piece, b: Piece): number {
  let depth = Infinity;
  for (const axis of [...edgeNormals(a), ...edgeNormals(b)]) {
    const [aMin, aMax] = project(a, axis);
    const [bMin, bMax] = project(b, axis);
    depth = Math.min(depth, Math.min(aMax, bMax) - Math.max(aMin, bMin));
  }
  return depth;
}

/** The part of the convex `piece` on the outer side of the edge a -> b of a counter-clockwise convex polygon (right of the directed line), clipped as a convex polygon. */
function clipOutside(piece: Piece, a: Vec2, b: Vec2): Vec2[] {
  const side = (point: Vec2): number => (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
  const out: Vec2[] = [];
  for (let index = 0; index < piece.length; index += 1) {
    const [p, q] = [piece[index] as Vec2, piece[(index + 1) % piece.length] as Vec2];
    const [sp, sq] = [-side(p), -side(q)];
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

const clipInside = (piece: Piece, a: Vec2, b: Vec2): Vec2[] => clipOutside(piece, b, a);

/** `piece` minus the convex counter-clockwise `cutter`, as convex pieces with positive area. */
function subtract(piece: Piece, cutter: Piece): Piece[] {
  const result: Piece[] = [];
  let rest: Piece = piece;
  for (let index = 0; index < cutter.length && rest.length >= 3; index += 1) {
    const [a, b] = [cutter[index] as Vec2, cutter[(index + 1) % cutter.length] as Vec2];
    const outside = clipOutside(rest, a, b);
    if (outside.length >= 3 && Math.abs(polygonArea(outside)) > AREA_EPSILON) result.push(outside);
    rest = clipInside(rest, a, b);
  }
  return result;
}

/** True when the rectangle lies inside the union of `pieces` (what is left after subtracting every piece has no area). */
export function coveredBy(rectangle: Piece, pieces: readonly Piece[]): boolean {
  let left: Piece[] = [rectangle];
  for (const cutter of pieces) {
    left = left.flatMap((part) => subtract(part, cutter));
    if (left.length === 0) return true;
  }
  return left.length === 0;
}

/** Whether the point lies in a convex counter-clockwise piece (boundary included). */
export function pieceContains(piece: Piece, point: Vec2): boolean {
  return piece.every((a, index) => {
    const b = piece[(index + 1) % piece.length] as Vec2;
    return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) >= -EPSILON;
  });
}
