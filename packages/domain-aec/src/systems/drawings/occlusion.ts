/**
 * Inter-object hidden-line removal: the parts of an outline edge that lie behind a front-facing triangle of ANOTHER body (another entity) in the view direction. Triangles are projected
 * to (u, v, depth, depth growing toward the viewer) into a compressed grid sized to the triangle count; an edge is cut where its 2D track enters a triangle whose plane is nearer
 * than the edge by more than 0.5 mm (contact faces do not hide each other). Deterministic: triangles and edges are visited in input order. Typed arrays throughout.
 */

const DEPTH_EPS = 0.5;
const MIN_PIECE = 1e-3;
const MAX_CELLS = 256;

export interface Occluders {
  /** u, v, depth of the three corners of each triangle. */
  readonly uvd: Float64Array;
  /** Body (entity) of each triangle. */
  readonly owner: Int32Array;
  readonly triangles: number;
  readonly u0: number;
  readonly v0: number;
  readonly cellU: number;
  readonly cellV: number;
  readonly cells: number;
  readonly offsets: Int32Array;
  readonly items: Int32Array;
}

const clamp = (value: number, high: number): number => Math.min(high, Math.max(0, value));

/** The grid index of the triangles `uvd` (9 numbers each, `owner` per triangle) over the rectangle u0..u1 x v0..v1. */
export function buildOccluders(uvd: Float64Array, owner: Int32Array, rect: { u0: number; v0: number; u1: number; v1: number }): Occluders {
  const triangles = owner.length;
  const cells = Math.max(4, Math.min(MAX_CELLS, Math.ceil(Math.sqrt(triangles) / 2)));
  const [width, height] = [Math.max(rect.u1 - rect.u0, 1e-9), Math.max(rect.v1 - rect.v0, 1e-9)];
  const [cellU, cellV] = [width / cells, height / cells];
  const counts = new Int32Array(cells * cells + 1);
  const keep = new Uint8Array(triangles);
  const range = (t: number): [number, number, number, number] | null => {
    const b = t * 9;
    const us = [uvd[b] as number, uvd[b + 3] as number, uvd[b + 6] as number];
    const vs = [uvd[b + 1] as number, uvd[b + 4] as number, uvd[b + 7] as number];
    const [lo, hi] = [
      Math.min(us[0] as number, us[1] as number, us[2] as number),
      Math.max(us[0] as number, us[1] as number, us[2] as number),
    ];
    const [lov, hiv] = [
      Math.min(vs[0] as number, vs[1] as number, vs[2] as number),
      Math.max(vs[0] as number, vs[1] as number, vs[2] as number),
    ];
    const area =
      ((us[1] as number) - (us[0] as number)) * ((vs[2] as number) - (vs[0] as number)) -
      ((vs[1] as number) - (vs[0] as number)) * ((us[2] as number) - (us[0] as number));
    if (
      Math.abs(area) <= 1e-9 * ((hi - lo) * (hi - lo) + (hiv - lov) * (hiv - lov)) ||
      hi < rect.u0 ||
      lo > rect.u1 ||
      hiv < rect.v0 ||
      lov > rect.v1
    )
      return null;
    return [
      clamp(Math.floor((lo - rect.u0) / cellU), cells - 1),
      clamp(Math.floor((hi - rect.u0) / cellU), cells - 1),
      clamp(Math.floor((lov - rect.v0) / cellV), cells - 1),
      clamp(Math.floor((hiv - rect.v0) / cellV), cells - 1),
    ];
  };
  for (let t = 0; t < triangles; t += 1) {
    const r = range(t);
    if (r === null) continue;
    keep[t] = 1;
    for (let cu = r[0]; cu <= r[1]; cu += 1)
      for (let cv = r[2]; cv <= r[3]; cv += 1) counts[cu * cells + cv + 1] = (counts[cu * cells + cv + 1] as number) + 1;
  }
  for (let c = 0; c < cells * cells; c += 1) counts[c + 1] = (counts[c + 1] as number) + (counts[c] as number);
  const items = new Int32Array(counts[cells * cells] as number);
  const fill = counts.slice(0, cells * cells);
  for (let t = 0; t < triangles; t += 1) {
    if (keep[t] === 0) continue;
    const r = range(t) as [number, number, number, number];
    for (let cu = r[0]; cu <= r[1]; cu += 1)
      for (let cv = r[2]; cv <= r[3]; cv += 1) {
        const c = cu * cells + cv;
        items[fill[c] as number] = t;
        fill[c] = (fill[c] as number) + 1;
      }
  }
  return { uvd, owner, triangles, u0: rect.u0, v0: rect.v0, cellU, cellV, cells, offsets: counts, items };
}

/** Parameter range of segment (au, av)-(bu, bv) inside triangle t (u, v only), or null. */
function insideRange(o: Occluders, t: number, au: number, av: number, bu: number, bv: number, out: number[]): boolean {
  const p = o.uvd;
  const b = t * 9;
  const orientation =
    ((p[b + 3] as number) - (p[b] as number)) * ((p[b + 7] as number) - (p[b + 1] as number)) -
      ((p[b + 4] as number) - (p[b + 1] as number)) * ((p[b + 6] as number) - (p[b] as number)) >
    0
      ? 1
      : -1;
  let [t0, t1] = [0, 1];
  for (let k = 0; k < 3; k += 1) {
    const s = b + k * 3;
    const e = b + ((k + 1) % 3) * 3;
    const [sx, sy, ex, ey] = [p[s] as number, p[s + 1] as number, p[e] as number, p[e + 1] as number];
    const fa = orientation * ((ex - sx) * (av - sy) - (ey - sy) * (au - sx));
    const fb = orientation * ((ex - sx) * (bv - sy) - (ey - sy) * (bu - sx));
    if (fa < 0 && fb < 0) return false;
    if (fa < 0 || fb < 0) {
      const t = fa / (fa - fb);
      if (fa < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (t1 - t0 <= 1e-9) return false;
  out[0] = t0;
  out[1] = t1;
  return true;
}

/** Depth of the plane of triangle t at (u, v); the barycentric coordinates are clamped so a point on a boundary stays on the triangle. */
function planeDepth(o: Occluders, t: number, u: number, v: number): number {
  const p = o.uvd;
  const b = t * 9;
  const [e1u, e1v, e1d] = [
    (p[b + 3] as number) - (p[b] as number),
    (p[b + 4] as number) - (p[b + 1] as number),
    (p[b + 5] as number) - (p[b + 2] as number),
  ];
  const [e2u, e2v, e2d] = [
    (p[b + 6] as number) - (p[b] as number),
    (p[b + 7] as number) - (p[b + 1] as number),
    (p[b + 8] as number) - (p[b + 2] as number),
  ];
  const det = e1u * e2v - e1v * e2u;
  const [du, dv] = [u - (p[b] as number), v - (p[b + 1] as number)];
  const s = clamp((du * e2v - dv * e2u) / det, 1);
  const w = clamp((e1u * dv - e1v * du) / det, 1);
  return (p[b + 2] as number) + s * e1d + w * e2d;
}

/**
 * Splits the edge a-b (u, v, depth; `owner` = its body) into visible pieces and pieces hidden behind other bodies. Pieces are pushed as u0, v0, u1, v1; `hidden` may be null when the
 * hidden pieces are not wanted.
 */
export function splitEdge(
  o: Occluders,
  stamp: Int32Array,
  mark: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  owner: number,
  visible: number[],
  hidden: number[] | null,
): void {
  const [lo, hi] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [lov, hiv] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const cu0 = clamp(Math.floor((lo - o.u0) / o.cellU), o.cells - 1);
  const cu1 = clamp(Math.floor((hi - o.u0) / o.cellU), o.cells - 1);
  const cv0 = clamp(Math.floor((lov - o.v0) / o.cellV), o.cells - 1);
  const cv1 = clamp(Math.floor((hiv - o.v0) / o.cellV), o.cells - 1);
  const ranges: Array<[number, number]> = [];
  const span: number[] = [0, 0];
  for (let cu = cu0; cu <= cu1; cu += 1)
    for (let cv = cv0; cv <= cv1; cv += 1) {
      const c = cu * o.cells + cv;
      for (let k = o.offsets[c] as number; k < (o.offsets[c + 1] as number); k += 1) {
        const t = o.items[k] as number;
        if (stamp[t] === mark || o.owner[t] === owner) continue;
        stamp[t] = mark;
        if (!insideRange(o, t, a[0], a[1], b[0], b[1], span)) continue;
        const [s0, s1] = [span[0] as number, span[1] as number];
        const f = (x: number): number =>
          planeDepth(o, t, a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x) - (a[2] + (b[2] - a[2]) * x) - DEPTH_EPS;
        const [f0, f1] = [f(s0), f(s1)];
        if (f0 <= 0 && f1 <= 0) continue;
        const cross = f0 / (f0 - f1);
        ranges.push(f0 > 0 && f1 > 0 ? [s0, s1] : f0 > 0 ? [s0, s0 + cross * (s1 - s0)] : [s0 + cross * (s1 - s0), s1]);
      }
    }
  ranges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const at = (target: number[] | null, from: number, to: number): void => {
    if (target !== null && (to - from) * length > MIN_PIECE)
      target.push(a[0] + (b[0] - a[0]) * from, a[1] + (b[1] - a[1]) * from, a[0] + (b[0] - a[0]) * to, a[1] + (b[1] - a[1]) * to);
  };
  let cursor = 0;
  for (const [from, to] of ranges) {
    if (to <= cursor) continue;
    at(visible, cursor, Math.max(cursor, from));
    at(hidden, Math.max(cursor, from), to);
    cursor = to;
  }
  at(visible, cursor, 1);
}
