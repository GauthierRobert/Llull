/**
 * True outlines (FR-S3P-36): the evaluated bodies of an object (equipment shells, steel profiles, pipe parts, fittings) cut to what a view shows (window depth range, section cut: triangles
 * are clipped at the planes and the plane-mesh segments are drawn as cut lines on the viewer side) and projected as silhouette edges (a front and a back triangle meet, edge-on triangles
 * count as both), boundary edges and crease edges (dihedral angle over 35 degrees). Edges whose triangles both face away are not drawn; hidden-line removal between bodies is `occlusion.ts`.
 * Deterministic: vertices are welded on a 1 / 1000 mm grid with an integer hash and everything keeps triangle order; coordinates are plain doubles rounded by the writers.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { pointInPolygon } from '@lib/polygon';
import type { Volume } from '../spaces/volume';
import type { HiddenLineBody, HiddenLineBodyLines, HiddenLinePort, HiddenLineView } from '@core/geometry/drawingTracePort';
import { entityMesh } from './meshes';
import type { ViewSpec } from './model';
import { buildOccluders, splitEdge } from './occlusion';
import { projectionOf, type Projection, type Rect } from './project';

const FEATURE_COS = Math.cos((35 * Math.PI) / 180);
const SIDE_EPS = 1e-3;
const GRID = 1000;

/** Depth-axis bounds of what a view shows and the plane on the viewer side (where cut lines are drawn). */
function depthBounds(spec: ViewSpec, projection: Projection, window: Volume): { low: number; high: number; viewerPlane: number } {
  const axis = projection.depthAxis;
  let [low, high] = [window.min[axis], window.max[axis]];
  if (spec.view === 'section') {
    const cutAt = spec.cutAt ?? (low + high) / 2;
    if (projection.keep === 1) low = Math.max(low, cutAt);
    else high = Math.min(high, cutAt);
  }
  return { low, high, viewerPlane: projection.viewer[axis] > 0 ? high : low };
}

/** The entities of `entityIds` whose extent reaches into what a view shows (window box, section kept side, detail window): the ones whose shape the view can draw. */
export function entitiesInView(doc: CadDocument, entityIds: readonly string[], spec: ViewSpec, window: Volume): string[] {
  const projection = projectionOf(spec);
  const { low, high } = depthBounds(spec, projection, window);
  const axis = projection.depthAxis;
  return entityIds.filter((id) => {
    const mesh = entityMesh(doc, id);
    if (mesh === null) return false;
    if (([0, 1, 2] as const).some((k) => mesh.max[k] < window.min[k] || mesh.min[k] > window.max[k])) return false;
    if (mesh.max[axis] < low || mesh.min[axis] > high) return false;
    if (spec.view === 'detail' && spec.window !== undefined)
      return (
        mesh.max[0] >= spec.window.min[0] &&
        mesh.min[0] <= spec.window.max[0] &&
        mesh.max[1] >= spec.window.min[1] &&
        mesh.min[1] <= spec.window.max[1]
      );
    return true;
  });
}

/** Triangles (9 numbers each) clipped to low <= depth <= high; `cuts` receives the plane segments on `viewerPlane` (6 numbers each) when that plane really cut a triangle. */
function clipTriangles(
  positions: Float64Array,
  axis: number,
  low: number,
  high: number,
  viewerPlane: number,
  tris: number[],
  cuts: number[],
): void {
  const count = positions.length / 9;
  for (let t = 0; t < count; t += 1) {
    const b = t * 9;
    const d = [positions[b + axis] as number, positions[b + 3 + axis] as number, positions[b + 6 + axis] as number];
    const [dmin, dmax] = [
      Math.min(d[0] as number, d[1] as number, d[2] as number),
      Math.max(d[0] as number, d[1] as number, d[2] as number),
    ];
    if (dmax < low || dmin > high) continue;
    if (dmin >= low && dmax <= high) {
      for (let k = 0; k < 9; k += 1) tris.push(positions[b + k] as number);
      continue;
    }
    let poly: number[][] = [0, 1, 2].map((k) => [
      positions[b + k * 3] as number,
      positions[b + k * 3 + 1] as number,
      positions[b + k * 3 + 2] as number,
    ]);
    for (const [value, keepAbove] of [
      [low, true],
      [high, false],
    ] as const) {
      const next: number[][] = [];
      const onPlane: number[][] = [];
      poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length] as number[];
        const [dp, dq] = [(p[axis] as number) - value, (q[axis] as number) - value];
        const [pin, qin] = [keepAbove ? dp >= 0 : dp <= 0, keepAbove ? dq >= 0 : dq <= 0];
        if (pin) next.push(p);
        if (pin !== qin) {
          const s = dp / (dp - dq);
          const m = [0, 1, 2].map((k) => (p[k] as number) + ((q[k] as number) - (p[k] as number)) * s);
          m[axis] = value;
          next.push(m);
          onPlane.push(m);
        }
      });
      poly = next;
      if (value === viewerPlane && onPlane.length === 2) appendTo(cuts, [...(onPlane[0] as number[]), ...(onPlane[1] as number[])]);
      if (poly.length < 3) break;
    }
    for (let k = 1; k + 1 < poly.length; k += 1) for (const p of [poly[0], poly[k], poly[k + 1]] as number[][]) appendTo(tris, p);
  }
}

interface Extracted {
  /** Edges as ax, ay, az, bx, by, bz. */
  edges: number[];
  /** Front-facing triangles (9 numbers each): what the body hides behind it. */
  front: Float64Array;
}

/** Hash of an exact integer held in a double (up to 2^53): both 32-bit halves, so site coordinates in mm weld like any other. */
const foldHash = (value: number): number => Math.imul(value | 0, 73856093) ^ Math.imul(Math.floor(value / 4294967296) | 0, 19349663);

/** Welds the corners of `tris` on the 1 / 1000 mm grid (exact: `Math.round(p * 1000)` is an integer below 2^53): vertex id per corner and the unique coordinates. */
function weld(tris: ArrayLike<number>): { ids: Int32Array; x: Float64Array; y: Float64Array; z: Float64Array; count: number } {
  const corners = tris.length / 3;
  let size = 16;
  while (size < corners * 2) size *= 2;
  const table = new Int32Array(size);
  const [qx, qy, qz] = [new Float64Array(corners), new Float64Array(corners), new Float64Array(corners)];
  const [x, y, z] = [new Float64Array(corners), new Float64Array(corners), new Float64Array(corners)];
  const ids = new Int32Array(corners);
  let count = 0;
  for (let c = 0; c < corners; c += 1) {
    const [px, py, pz] = [tris[c * 3] as number, tris[c * 3 + 1] as number, tris[c * 3 + 2] as number];
    const [ix, iy, iz] = [Math.round(px * GRID), Math.round(py * GRID), Math.round(pz * GRID)];
    let slot = (foldHash(ix) ^ Math.imul(foldHash(iy), 83492791) ^ Math.imul(foldHash(iz), 2654435761)) & (size - 1);
    for (;;) {
      const held = table[slot] as number;
      if (held === 0) {
        qx[count] = ix;
        qy[count] = iy;
        qz[count] = iz;
        x[count] = px;
        y[count] = py;
        z[count] = pz;
        table[slot] = ++count;
        ids[c] = count - 1;
        break;
      }
      if (qx[held - 1] === ix && qy[held - 1] === iy && qz[held - 1] === iz) {
        ids[c] = held - 1;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  return { ids, x, y, z, count };
}

/** Silhouette, boundary and crease edges of `tris` for the viewer direction, plus the cut segments `cuts`. */
function extract(tris: ArrayLike<number>, cuts: readonly number[], viewer: readonly [number, number, number]): Extracted {
  const triangles = tris.length / 9;
  const w = weld(tris);
  const normals = new Float64Array(triangles * 3);
  const side = new Int8Array(triangles);
  const ok = new Uint8Array(triangles);
  const front = new Float64Array(triangles * 9);
  let frontCount = 0;
  for (let t = 0; t < triangles; t += 1) {
    const b = t * 9;
    const [ux, uy, uz] = [
      (tris[b + 3] as number) - (tris[b] as number),
      (tris[b + 4] as number) - (tris[b + 1] as number),
      (tris[b + 5] as number) - (tris[b + 2] as number),
    ];
    const [vx, vy, vz] = [
      (tris[b + 6] as number) - (tris[b] as number),
      (tris[b + 7] as number) - (tris[b + 1] as number),
      (tris[b + 8] as number) - (tris[b + 2] as number),
    ];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(nx, ny, nz);
    const scale = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
    if (length <= 1e-9 * Math.max(scale, 1e-12) || length < 1e-12) continue;
    ok[t] = 1;
    normals[t * 3] = nx / length;
    normals[t * 3 + 1] = ny / length;
    normals[t * 3 + 2] = nz / length;
    const dot = (nx * viewer[0] + ny * viewer[1] + nz * viewer[2]) / length;
    side[t] = dot > SIDE_EPS ? 1 : dot < -SIDE_EPS ? -1 : 0;
    if (side[t] === 1) {
      for (let k = 0; k < 9; k += 1) front[frontCount * 9 + k] = tris[b + k] as number;
      frontCount += 1;
    }
  }
  // Edge table: open addressing on the vertex-pair key; per edge the first two triangles, the use count and whether a non-back-facing triangle uses it.
  const slots = triangles * 3;
  let size = 16;
  while (size < slots * 2) size *= 2;
  const table = new Int32Array(size);
  const [ekey, ea, eb, e1, e2, en, eany] = [
    new Float64Array(slots),
    new Int32Array(slots),
    new Int32Array(slots),
    new Int32Array(slots),
    new Int32Array(slots),
    new Int32Array(slots),
    new Uint8Array(slots),
  ];
  const stride = w.count + 1;
  let edgeCount = 0;
  for (let t = 0; t < triangles; t += 1) {
    if (ok[t] === 0) continue;
    const visible = (side[t] as number) >= 0 ? 1 : 0;
    for (let k = 0; k < 3; k += 1) {
      const [a, b] = [w.ids[t * 3 + k] as number, w.ids[t * 3 + ((k + 1) % 3)] as number];
      if (a === b) continue;
      const key = Math.min(a, b) * stride + Math.max(a, b);
      let slot = (Math.imul(Math.floor(key / 4294967296) ^ 0x9e3779b9, 2654435761) ^ Math.imul(key >>> 0, 40503)) & (size - 1);
      for (;;) {
        const held = table[slot] as number;
        if (held === 0) {
          ekey[edgeCount] = key;
          ea[edgeCount] = a;
          eb[edgeCount] = b;
          e1[edgeCount] = t;
          e2[edgeCount] = -1;
          en[edgeCount] = 1;
          eany[edgeCount] = visible;
          table[slot] = ++edgeCount;
          break;
        }
        if (ekey[held - 1] === key) {
          const e = held - 1;
          if (en[e] === 1) e2[e] = t;
          en[e] = (en[e] as number) + 1;
          if (visible === 1) eany[e] = 1;
          break;
        }
        slot = (slot + 1) & (size - 1);
      }
    }
  }
  const edges: number[] = [];
  for (let e = 0; e < edgeCount; e += 1) {
    const [t1, t2] = [e1[e] as number, e2[e] as number];
    let drawn: boolean;
    if (en[e] !== 2) drawn = eany[e] === 1;
    else if (side[t1] !== side[t2]) drawn = true;
    else if (side[t1] === -1) drawn = false;
    else
      drawn =
        (normals[t1 * 3] as number) * (normals[t2 * 3] as number) +
          (normals[t1 * 3 + 1] as number) * (normals[t2 * 3 + 1] as number) +
          (normals[t1 * 3 + 2] as number) * (normals[t2 * 3 + 2] as number) <
        FEATURE_COS;
    if (!drawn) continue;
    const [a, b] = [ea[e] as number, eb[e] as number];
    edges.push(w.x[a] as number, w.y[a] as number, w.z[a] as number);
    edges.push(w.x[b] as number, w.y[b] as number, w.z[b] as number);
  }
  appendTo(edges, cuts);
  return { edges, front: front.subarray(0, frontCount * 9) };
}

/** Liang-Barsky: the parameter range of segment a-b inside `rect`, or null. */
function clipParams(au: number, av: number, bu: number, bv: number, rect: Rect): readonly [number, number] | null {
  let [t0, t1] = [0, 1];
  const [du, dv] = [bu - au, bv - av];
  for (const [p, q] of [
    [-du, au - rect.u0],
    [du, rect.u1 - au],
    [-dv, av - rect.v0],
    [dv, rect.v1 - av],
  ] as const) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t1 - t0 < 1e-9 || Math.hypot(du * (t1 - t0), dv * (t1 - t0)) < 1e-6 ? null : [t0, t1];
}

/** The pieces of the segment (u0, v0, u1, v1) whose middle lies inside `polygon`. */
function insidePolygon(piece: readonly number[], polygon: readonly Vec2[], out: number[]): void {
  const [au, av, bu, bv] = piece as [number, number, number, number];
  const cuts = [0, 1];
  polygon.forEach((from, i) => {
    const to = polygon[(i + 1) % polygon.length] as Vec2;
    const [ex, ey] = [to[0] - from[0], to[1] - from[1]];
    const [dx, dy] = [bu - au, bv - av];
    const det = dx * ey - dy * ex;
    if (Math.abs(det) < 1e-12) return;
    const t = ((from[0] - au) * ey - (from[1] - av) * ex) / det;
    const s = ((from[0] - au) * dy - (from[1] - av) * dx) / det;
    if (t > 0 && t < 1 && s >= 0 && s <= 1) cuts.push(t);
  });
  cuts.sort((x, y) => x - y);
  for (let k = 0; k + 1 < cuts.length; k += 1) {
    const [t0, t1] = [cuts[k] as number, cuts[k + 1] as number];
    const mid = (t0 + t1) / 2;
    if (t1 - t0 > 1e-9 && pointInPolygon([au + (bu - au) * mid, av + (bv - av) * mid], polygon))
      out.push(au + (bu - au) * t0, av + (bv - av) * t0, au + (bu - au) * t1, av + (bv - av) * t1);
  }
}

/** The lines of one member in a view: visible pieces and pieces hidden behind other bodies (u0, v0, u1, v1 each), and how many edges the body produced before hiding. */
export interface MemberLines {
  readonly visible: readonly number[];
  readonly hidden: readonly number[];
  readonly produced: number;
}

/** Whether a native answer is usable: one entry per body, whole pieces (4 numbers) and finite values. */
function validAnswer(answer: readonly HiddenLineBodyLines[], bodies: number): boolean {
  const sound = (values: Float64Array): boolean => values.length % 4 === 0 && values.every(Number.isFinite);
  return (
    answer.length === bodies &&
    answer.every((lines) => sound(lines.visible) && sound(lines.hidden) && Number.isInteger(lines.produced) && lines.produced >= 0)
  );
}

/** Snaps to 1/1000 (half up), the precision of every trace path, so the native and the TypeScript trace write the same digits. */
const snap = (value: number): number => Math.floor(value * 1000 + 0.5) / 1000;

/** The TypeScript trace of `bodies` in `view` (the twin of `llull-compute hlr`; same lines after snapping). */
export function traceLocal(view: HiddenLineView, bodies: readonly HiddenLineBody[]): HiddenLineBodyLines[] {
  const { depthAxis, low, high, viewerPlane } = view;
  const lift = (x: number, y: number, z: number): [number, number, number] => {
    const p = [x, y, z] as const;
    return [view.uSign * p[view.uAxis], p[view.vAxis], x * view.viewer[0] + y * view.viewer[1] + z * view.viewer[2]];
  };
  const rect: Rect = { u0: view.rect[0], v0: view.rect[1], u1: view.rect[2], v1: view.rect[3] };
  const extracted: Extracted[] = [];
  const frontPieces: Float64Array[] = [];
  const frontOwner: number[] = [];
  for (const given of bodies) {
    const body = given.positions.every(Number.isFinite) ? given : { ...given, positions: new Float64Array(0) };
    let [dmin, dmax] = [Infinity, -Infinity];
    for (let k = depthAxis; k < body.positions.length; k += 3) {
      const value = body.positions[k] as number;
      if (value < dmin) dmin = value;
      if (value > dmax) dmax = value;
    }
    const cuts: number[] = [];
    let tris: ArrayLike<number> = body.positions;
    if (dmin < low || dmax > high) {
      const clipped: number[] = [];
      clipTriangles(body.positions, depthAxis, low, high, viewerPlane, clipped, cuts);
      tris = clipped;
    }
    const found = extract(tris, cuts, view.viewer);
    const owner = extracted.length;
    extracted.push(found);
    const uvd = new Float64Array(found.front.length);
    for (let c = 0; c < found.front.length / 3; c += 1) {
      const l = lift(found.front[c * 3] as number, found.front[c * 3 + 1] as number, found.front[c * 3 + 2] as number);
      uvd[c * 3] = l[0];
      uvd[c * 3 + 1] = l[1];
      uvd[c * 3 + 2] = l[2];
    }
    frontPieces.push(uvd);
    for (let t = 0; t < found.front.length / 9; t += 1) frontOwner.push(owner);
  }
  const merged = new Float64Array(frontPieces.reduce((sum, piece) => sum + piece.length, 0));
  let cursor = 0;
  for (const piece of frontPieces) {
    merged.set(piece, cursor);
    cursor += piece.length;
  }
  const occluders = buildOccluders(merged, Int32Array.from(frontOwner), rect);
  const stamp = new Int32Array(occluders.triangles);
  let mark = 0;
  return extracted.map(({ edges }, owner) => {
    const [visible, hidden]: [number[], number[]] = [[], []];
    let produced = 0;
    for (let e = 0; e < edges.length; e += 6) {
      const [a, b] = [
        lift(edges[e] as number, edges[e + 1] as number, edges[e + 2] as number),
        lift(edges[e + 3] as number, edges[e + 4] as number, edges[e + 5] as number),
      ];
      const range = clipParams(a[0], a[1], b[0], b[1], rect);
      if (range === null) continue;
      const at = (t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      produced += 1;
      mark += 1;
      splitEdge(occluders, stamp, mark, at(range[0]), at(range[1]), owner, visible, bodies[owner]?.wantHidden === true ? hidden : null);
    }
    return { visible: Float64Array.from(visible, snap), hidden: Float64Array.from(hidden, snap), produced };
  });
}

/**
 * Traces the bodies of `members` in a view: cut to the view, edges extracted, hidden lines removed against the front faces of every other body (hidden pieces are kept for members in
 * `wantHidden`), by the native tracer `port` when the host has one (else, or when it fails, in TypeScript), in a prism volume clipped to its polygon in plan.
 * @invariant entities are read through `entitiesInView`, the same list the content hash digests; both paths give the same lines after snapping
 */
export function traceView(
  doc: CadDocument,
  members: ReadonlyArray<{ readonly id: string; readonly entityIds: readonly string[] }>,
  spec: ViewSpec,
  window: Volume,
  rect: Rect,
  wantHidden: ReadonlySet<string>,
  port: HiddenLinePort | null | undefined = undefined,
): Map<string, MemberLines> {
  const projection = projectionOf(spec);
  const { low, high, viewerPlane } = depthBounds(spec, projection, window);
  const view: HiddenLineView = {
    viewer: projection.viewer,
    uAxis: projection.uAxis,
    uSign: projection.uSign,
    vAxis: projection.vAxis,
    depthAxis: projection.depthAxis,
    rect: [rect.u0, rect.v0, rect.u1, rect.v1],
    low,
    high,
    viewerPlane,
  };
  const owners: string[] = [];
  const bodies: HiddenLineBody[] = [];
  const finite = (values: Float64Array): boolean => values.every(Number.isFinite);
  for (const member of members)
    for (const id of entitiesInView(doc, member.entityIds, spec, window)) {
      const mesh = entityMesh(doc, id);
      if (mesh === null || !finite(mesh.positions)) continue;
      owners.push(member.id);
      bodies.push({ positions: mesh.positions, wantHidden: wantHidden.has(member.id) });
    }
  const native = port?.trace(view, bodies);
  const traced = native?.ok === true && validAnswer(native.bodies, bodies.length) ? native.bodies : traceLocal(view, bodies);
  const out = new Map<string, { visible: number[]; hidden: number[]; produced: number }>();
  const polygon = window.polygon;
  traced.forEach((body, index) => {
    const member = owners[index] as string;
    const lines = out.get(member) ?? { visible: [], hidden: [], produced: 0 };
    out.set(member, lines);
    lines.produced += body.produced;
    for (const [from, into] of [
      [body.visible, lines.visible],
      [body.hidden, lines.hidden],
    ] as const) {
      if (polygon !== undefined && projection.depthAxis === 2)
        for (let k = 0; k < from.length; k += 4) insidePolygon(Array.from(from.subarray(k, k + 4)), polygon, into);
      else for (let k = 0; k < from.length; k += 1) into.push(from[k] as number);
    }
  });
  return out;
}

function appendTo(target: number[], source: readonly number[]): void {
  for (let k = 0; k < source.length; k += 1) target.push(source[k] as number);
}
