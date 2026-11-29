/**
 * Narrow phase of member clashes (VIS1): the prototype triangles of an array member, at the member transform, against an oriented box.
 * @invariant exact for a box other body (triangle x box separating-axis test, plus a per-solid ray parity test for a box that sits wholly inside a closed prototype);
 *   null (unknown, the caller keeps the box result) once the shared triangle budget is spent; sound filter against a member other body (its box contains its mesh)
 */

import type { Vec3 } from '@core/model/types';
import type { OrientedBox } from './clashBoxes';

/** Prototype of an array: triangles in component space (9 numbers each) and the array scale. */
export interface Prototype {
  readonly triangles: Float64Array;
  /** End triangle index of each solid of the component (ascending): the ray parity is taken per solid, so overlapping solids do not cancel. */
  readonly solidEnds: readonly number[];
  readonly scale: Vec3;
}

/** Placement of one member: world position and the columns of its rotation matrix. */
export interface Placement {
  readonly origin: Vec3;
  readonly axes: readonly [Vec3, Vec3, Vec3];
}

/** Triangles above this per prototype keep box fidelity (cost bound of one member x body test). */
export const MAX_PROTOTYPE_TRIANGLES = 2000;
/** Triangle tests one `check_clashes` run may spend in total; later hits keep box fidelity. */
export const NARROW_TRIANGLE_BUDGET = 10_000_000;

export interface Budget {
  remaining: number;
}

/** Gap below which a triangle that grazes the box counts as touching, not penetrating (float noise of the frame change). */
const GRAZE = 1e-9;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** True when the direction `(ux, uy, uz)` (edge x box axis) separates the triangle `v` from the box; a zero direction separates nothing. */
function edgeSeparates(ux: number, uy: number, uz: number, v: Float64Array, hx: number, hy: number, hz: number): boolean {
  const length = Math.hypot(ux, uy, uz);
  if (length === 0) return false;
  const p0 = ux * (v[0] as number) + uy * (v[1] as number) + uz * (v[2] as number);
  const p1 = ux * (v[3] as number) + uy * (v[4] as number) + uz * (v[5] as number);
  const p2 = ux * (v[6] as number) + uy * (v[7] as number) + uz * (v[8] as number);
  const r = hx * Math.abs(ux) + hy * Math.abs(uy) + hz * Math.abs(uz);
  return Math.min(p0, p1, p2) >= r - GRAZE * length || Math.max(p0, p1, p2) <= GRAZE * length - r;
}

/**
 * True when the triangle (`v`: 9 numbers in the box frame) is separated from the box `[-h, h]`, or merely touches it, by one of the 3 box axes, the
 * triangle plane or the 9 edge x axis directions (a degenerate direction is skipped, the others still decide).
 */
function separated(v: Float64Array, hx: number, hy: number, hz: number): boolean {
  const [ax, ay, az, bx, by, bz, cx, cy, cz] = v as unknown as [number, number, number, number, number, number, number, number, number];
  if (Math.min(ax, bx, cx) >= hx - GRAZE || Math.max(ax, bx, cx) <= GRAZE - hx) return true;
  if (Math.min(ay, by, cy) >= hy - GRAZE || Math.max(ay, by, cy) <= GRAZE - hy) return true;
  if (Math.min(az, bz, cz) >= hz - GRAZE || Math.max(az, bz, cz) <= GRAZE - hz) return true;
  const [e0x, e0y, e0z, e1x, e1y, e1z, e2x, e2y, e2z] = [bx - ax, by - ay, bz - az, cx - bx, cy - by, cz - bz, ax - cx, ay - cy, az - cz];
  const [nx, ny, nz] = [e0y * e1z - e0z * e1y, e0z * e1x - e0x * e1z, e0x * e1y - e0y * e1x];
  const normalLength = Math.hypot(nx, ny, nz);
  if (
    normalLength > 0 &&
    Math.abs(nx * ax + ny * ay + nz * az) >= hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz) - GRAZE * normalLength
  )
    return true;
  return (
    edgeSeparates(0, -e0z, e0y, v, hx, hy, hz) ||
    edgeSeparates(e0z, 0, -e0x, v, hx, hy, hz) ||
    edgeSeparates(-e0y, e0x, 0, v, hx, hy, hz) ||
    edgeSeparates(0, -e1z, e1y, v, hx, hy, hz) ||
    edgeSeparates(e1z, 0, -e1x, v, hx, hy, hz) ||
    edgeSeparates(-e1y, e1x, 0, v, hx, hy, hz) ||
    edgeSeparates(0, -e2z, e2y, v, hx, hy, hz) ||
    edgeSeparates(e2z, 0, -e2x, v, hx, hy, hz) ||
    edgeSeparates(-e2y, e2x, 0, v, hx, hy, hz)
  );
}

/** True when the edge (from `(y0, z0)` to `(y1, z1)`, wound counter-clockwise in yz) owns the points that lie exactly on it (top-left rule: no double count on a shared edge or vertex). */
const ownsEdge = (y0: number, z0: number, y1: number, z1: number): boolean => z1 > z0 || (z1 === z0 && y1 < y0);

/** True when the +x ray from the frame origin crosses the triangle (yz-projection point test with the top-left tie-break, hit at x > 0). */
function rayCrosses(v: Float64Array): boolean {
  const [ay, az, by, bz, cy, cz] = [v[1], v[2], v[4], v[5], v[7], v[8]] as [number, number, number, number, number, number];
  const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  if (area === 0) return false;
  // counter-clockwise order: a, b, c, or a, c, b when the area is negative
  const [y1, z1, y2, z2] = area > 0 ? [by, bz, cy, cz] : [cy, cz, by, bz];
  // exactly antisymmetric (edge(p, q) = -edge(q, p) bit for bit): a shared edge is owned by exactly one of its two triangles
  const edge = (py: number, pz: number, qy: number, qz: number): number => py * qz - pz * qy;
  const side = (py: number, pz: number, qy: number, qz: number): boolean => {
    const value = edge(py, pz, qy, qz);
    return value > 0 || (value === 0 && ownsEdge(py, pz, qy, qz));
  };
  if (!(side(ay, az, y1, z1) && side(y1, z1, y2, z2) && side(y2, z2, ay, az))) return false;
  const u = ((0 - ay) * (cz - az) - (0 - az) * (cy - ay)) / area;
  const w = ((by - ay) * (0 - az) - (bz - az) * (0 - ay)) / area;
  return (v[0] as number) + u * ((v[3] as number) - (v[0] as number)) + w * ((v[6] as number) - (v[0] as number)) > 0;
}

/**
 * Whether the prototype at `placement` touches `box` shrunk by `tolerance` (true / false), or null when the budget is spent.
 * @pure apart from `budget.remaining`
 */
export function meshHitsBox(
  prototype: Prototype,
  placement: Placement,
  box: OrientedBox,
  tolerance: number,
  budget: Budget,
): boolean | null {
  const count = prototype.triangles.length / 9;
  if (budget.remaining < count) return null;
  budget.remaining -= count;
  const half: Vec3 = [Math.max(0, box.half[0] - tolerance), Math.max(0, box.half[1] - tolerance), Math.max(0, box.half[2] - tolerance)];
  const offset: Vec3 = [placement.origin[0] - box.center[0], placement.origin[1] - box.center[1], placement.origin[2] - box.center[2]];
  // frame = M * (scale o local) + shift, M = box axes^T * member axes (scale folded into the columns)
  const m = new Float64Array(9);
  for (let row = 0; row < 3; row++)
    for (let column = 0; column < 3; column++)
      m[row * 3 + column] = dot(box.axes[row] as Vec3, placement.axes[column] as Vec3) * (prototype.scale[column] as number);
  const shift = [dot(box.axes[0], offset), dot(box.axes[1], offset), dot(box.axes[2], offset)] as [number, number, number];
  const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = m as unknown as [number, number, number, number, number, number, number, number, number];
  const source = prototype.triangles;
  const frame = new Float64Array(9);
  const crossings = new Array<number>(prototype.solidEnds.length).fill(0);
  let solid = 0;
  for (let t = 0; t < count; t++) {
    for (let at = t * 9, out = 0; out < 9; at += 3, out += 3) {
      const [x, y, z] = [source[at] as number, source[at + 1] as number, source[at + 2] as number];
      frame[out] = m0 * x + m1 * y + m2 * z + shift[0];
      frame[out + 1] = m3 * x + m4 * y + m5 * z + shift[1];
      frame[out + 2] = m6 * x + m7 * y + m8 * z + shift[2];
    }
    if (!separated(frame, half[0], half[1], half[2])) return true;
    while (t >= (prototype.solidEnds[solid] as number)) solid += 1;
    if (rayCrosses(frame)) crossings[solid] = (crossings[solid] as number) + 1;
  }
  return crossings.some((count) => count % 2 === 1);
}
