/**
 * Inter-object hidden-line removal: the parts of an outline edge that lie behind a triangle of ANOTHER drawn object in the view direction. Each triangle is projected to (u, v, depth);
 * an edge is cut where its 2D track enters a triangle and the triangle's plane is nearer to the viewer than the edge (by more than 0.5 mm, so contact faces do not hide each other).
 * A uniform grid over the view keeps it near linear. Deterministic: triangles and edges are visited in input order.
 */

import type { Triangle } from '@core/geometry/triangles';
import type { Vec2, Vec3 } from '@core/model/vectors';
import type { Edge } from './outlines';
import type { Projection, Rect } from './project';

const DEPTH_EPS = 0.5;
const CELLS = 48;
const MIN_PIECE = 1e-3;

interface Tri {
  readonly owner: string;
  readonly p: readonly [Vec3, Vec3, Vec3];
  readonly box: readonly [number, number, number, number];
}

export interface Occluders {
  readonly tris: readonly Tri[];
  readonly cells: ReadonlyMap<number, readonly number[]>;
  readonly rect: Rect;
  readonly projection: Projection;
}

/** A triangle as (u, v, depth) points; depth grows toward the viewer. */
const lift = (projection: Projection, point: Vec3): Vec3 => [
  projection.uSign * point[projection.uAxis],
  point[projection.vAxis],
  point[0] * projection.viewer[0] + point[1] * projection.viewer[1] + point[2] * projection.viewer[2],
];

const cellRange = (lo: number, hi: number, low: number, high: number): [number, number] => {
  const size = Math.max(high - low, 1e-9);
  const clamp = (value: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor(((value - low) / size) * CELLS)));
  return [clamp(lo), clamp(hi)];
};

/** Index of the triangles of every owner by grid cell. */
export function buildOccluders(
  owners: ReadonlyArray<{ readonly owner: string; readonly triangles: readonly Triangle[] }>,
  projection: Projection,
  rect: Rect,
): Occluders {
  const tris: Tri[] = [];
  const cells = new Map<number, number[]>();
  for (const { owner, triangles } of owners) {
    for (const triangle of triangles) {
      const p = [lift(projection, triangle[0]), lift(projection, triangle[1]), lift(projection, triangle[2])] as const;
      const area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
      if (Math.abs(area) < 1e-9) continue;
      const box = [
        Math.min(p[0][0], p[1][0], p[2][0]),
        Math.min(p[0][1], p[1][1], p[2][1]),
        Math.max(p[0][0], p[1][0], p[2][0]),
        Math.max(p[0][1], p[1][1], p[2][1]),
      ] as const;
      if (box[2] < rect.u0 || box[0] > rect.u1 || box[3] < rect.v0 || box[1] > rect.v1) continue;
      const index = tris.length;
      tris.push({ owner, p, box });
      const [cu0, cu1] = cellRange(box[0], box[2], rect.u0, rect.u1);
      const [cv0, cv1] = cellRange(box[1], box[3], rect.v0, rect.v1);
      for (let cu = cu0; cu <= cu1; cu += 1)
        for (let cv = cv0; cv <= cv1; cv += 1) {
          const list = cells.get(cu * CELLS + cv);
          if (list === undefined) cells.set(cu * CELLS + cv, [index]);
          else list.push(index);
        }
    }
  }
  return { tris, cells, rect, projection };
}

/** Parameter range of segment a-b (u, v) inside the triangle `p`, or null. */
function insideRange(a: Vec3, b: Vec3, p: Tri['p']): readonly [number, number] | null {
  const orientation = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]) > 0 ? 1 : -1;
  let [t0, t1] = [0, 1];
  for (let k = 0; k < 3; k += 1) {
    const [s, e] = [p[k] as Vec3, p[(k + 1) % 3] as Vec3];
    const side = (x: number, y: number): number => orientation * ((e[0] - s[0]) * (y - s[1]) - (e[1] - s[1]) * (x - s[0]));
    const [fa, fb] = [side(a[0], a[1]), side(b[0], b[1])];
    if (fa < 0 && fb < 0) return null;
    if (fa < 0 || fb < 0) {
      const t = fa / (fa - fb);
      if (fa < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

/** Depth of the plane of triangle `p` at (u, v). */
function planeDepth(p: Tri['p'], u: number, v: number): number {
  const [e1, e2] = [
    [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]],
    [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]],
  ] as const;
  const det = e1[0] * e2[1] - e1[1] * e2[0];
  const [du, dv] = [u - p[0][0], v - p[0][1]];
  const s = (du * e2[1] - dv * e2[0]) / det;
  const t = (e1[0] * dv - e1[1] * du) / det;
  return p[0][2] + s * e1[2] + t * e2[2];
}

/** The edge pieces `[t0, t1]` (parameters on the edge) hidden behind triangles of other owners, merged and sorted. */
function hiddenRanges(edge: Edge, owner: string, occluders: Occluders): Array<[number, number]> {
  const { projection, rect } = occluders;
  const [a, b] = [lift(projection, edge.a), lift(projection, edge.b)];
  const [lo, hi] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [lov, hiv] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const [cu0, cu1] = cellRange(lo, hi, rect.u0, rect.u1);
  const [cv0, cv1] = cellRange(lov, hiv, rect.v0, rect.v1);
  const seen = new Set<number>();
  const hidden: Array<[number, number]> = [];
  for (let cu = cu0; cu <= cu1; cu += 1)
    for (let cv = cv0; cv <= cv1; cv += 1)
      for (const index of occluders.cells.get(cu * CELLS + cv) ?? []) {
        if (seen.has(index)) continue;
        seen.add(index);
        const tri = occluders.tris[index] as Tri;
        if (tri.owner === owner || tri.box[2] < lo || tri.box[0] > hi || tri.box[3] < lov || tri.box[1] > hiv) continue;
        const inside = insideRange(a, b, tri.p);
        if (inside === null) continue;
        const f = (t: number): number =>
          planeDepth(tri.p, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) - (a[2] + (b[2] - a[2]) * t) - DEPTH_EPS;
        const [f0, f1] = [f(inside[0]), f(inside[1])];
        if (f0 <= 0 && f1 <= 0) continue;
        const cross = f0 / (f0 - f1);
        const range: [number, number] =
          f0 > 0 && f1 > 0
            ? [inside[0], inside[1]]
            : f0 > 0
              ? [inside[0], inside[0] + cross * (inside[1] - inside[0])]
              : [inside[0] + cross * (inside[1] - inside[0]), inside[1]];
        hidden.push(range);
      }
  hidden.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: Array<[number, number]> = [];
  for (const range of hidden) {
    const last = merged.at(-1);
    if (last !== undefined && range[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

export type Piece = readonly [Vec2, Vec2];

/** The visible and the hidden (behind another object) pieces of `edge`, in (u, v). */
export function splitEdge(edge: Edge, owner: string, occluders: Occluders): { visible: Piece[]; hidden: Piece[] } {
  const [a, b] = [lift(occluders.projection, edge.a), lift(occluders.projection, edge.b)];
  const at = (t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const ranges = hiddenRanges(edge, owner, occluders);
  const visible: Piece[] = [];
  const hidden: Piece[] = [];
  let cursor = 0;
  const push = (list: Piece[], from: number, to: number): void => {
    if ((to - from) * Math.hypot(b[0] - a[0], b[1] - a[1]) > MIN_PIECE) list.push([at(from), at(to)]);
  };
  for (const [from, to] of ranges) {
    push(visible, cursor, Math.max(cursor, from));
    push(hidden, Math.max(cursor, from), to);
    cursor = Math.max(cursor, to);
  }
  push(visible, cursor, 1);
  return { visible, hidden };
}
