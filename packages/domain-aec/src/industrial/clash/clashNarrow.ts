/**
 * Narrow phase of member clashes (VIS1): the prototype triangles of an array member, at the member transform, against an oriented box.
 * @invariant exact for a box other body (triangle x box separating-axis test, plus a ray parity test for a box that sits wholly inside a closed prototype);
 *   null (unknown, the caller keeps the box result) once the shared triangle budget is spent; sound filter against a member other body (its box contains its mesh)
 */

import type { Vec3 } from '@core/model/types';
import type { OrientedBox } from './clashBoxes';

/** Prototype of an array: triangles in component space (9 numbers each) and the array scale. */
export interface Prototype {
  readonly triangles: Float64Array;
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
export const NARROW_TRIANGLE_BUDGET = 30_000_000;

export interface Budget {
  remaining: number;
}

/** Gap below which a triangle that grazes the box counts as touching, not penetrating (float noise of the frame change). */
const GRAZE = 1e-9;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** True when the triangle (`v`: 9 numbers in the box frame) is separated or merely touches from the box `[-h, h]` by one of the 13 SAT axes, or the plane. */
function separated(v: Float64Array, h: Vec3): boolean {
  for (const axis of [0, 1, 2] as const) {
    const [a, b, c] = [v[axis] as number, v[3 + axis] as number, v[6 + axis] as number];
    if (Math.min(a, b, c) >= h[axis] - GRAZE || Math.max(a, b, c) <= GRAZE - h[axis]) return true;
  }
  const edges: Vec3[] = [
    [(v[3] as number) - (v[0] as number), (v[4] as number) - (v[1] as number), (v[5] as number) - (v[2] as number)],
    [(v[6] as number) - (v[3] as number), (v[7] as number) - (v[4] as number), (v[8] as number) - (v[5] as number)],
    [(v[0] as number) - (v[6] as number), (v[1] as number) - (v[7] as number), (v[2] as number) - (v[8] as number)],
  ];
  const normal: Vec3 = [
    (edges[0] as Vec3)[1] * (edges[1] as Vec3)[2] - (edges[0] as Vec3)[2] * (edges[1] as Vec3)[1],
    (edges[0] as Vec3)[2] * (edges[1] as Vec3)[0] - (edges[0] as Vec3)[0] * (edges[1] as Vec3)[2],
    (edges[0] as Vec3)[0] * (edges[1] as Vec3)[1] - (edges[0] as Vec3)[1] * (edges[1] as Vec3)[0],
  ];
  const first: Vec3 = [v[0] as number, v[1] as number, v[2] as number];
  if (Math.abs(dot(normal, first)) >= h[0] * Math.abs(normal[0]) + h[1] * Math.abs(normal[1]) + h[2] * Math.abs(normal[2])) return true;
  for (const e of edges)
    for (let k = 0; k < 3; k++) {
      const axis: Vec3 = k === 0 ? [0, -e[2], e[1]] : k === 1 ? [e[2], 0, -e[0]] : [-e[1], e[0], 0];
      if (axis[0] === 0 && axis[1] === 0 && axis[2] === 0) continue;
      const p0 = axis[0] * (v[0] as number) + axis[1] * (v[1] as number) + axis[2] * (v[2] as number);
      const p1 = axis[0] * (v[3] as number) + axis[1] * (v[4] as number) + axis[2] * (v[5] as number);
      const p2 = axis[0] * (v[6] as number) + axis[1] * (v[7] as number) + axis[2] * (v[8] as number);
      const r = h[0] * Math.abs(axis[0]) + h[1] * Math.abs(axis[1]) + h[2] * Math.abs(axis[2]);
      if (
        Math.min(p0, p1, p2) >= r - GRAZE * Math.hypot(axis[0], axis[1], axis[2]) ||
        Math.max(p0, p1, p2) <= GRAZE * Math.hypot(axis[0], axis[1], axis[2]) - r
      )
        return true;
    }
  return false;
}

/** The ray starts this far off the exact box centre in y and z, so it never runs along an edge shared by two triangles (a double count). */
const RAY_OFFSET: readonly [number, number] = [1.37e-7, 2.31e-7];

/** True when the +x ray from the frame origin crosses the triangle (yz-projection point test, hit at x > 0). */
function rayCrosses(v: Float64Array): boolean {
  const [ay, az, by, bz, cy, cz] = [v[1], v[2], v[4], v[5], v[7], v[8]] as [number, number, number, number, number, number];
  const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  if (area === 0) return false;
  const u = ((RAY_OFFSET[0] - ay) * (cz - az) - (RAY_OFFSET[1] - az) * (cy - ay)) / area;
  const w = ((by - ay) * (RAY_OFFSET[1] - az) - (bz - az) * (RAY_OFFSET[0] - ay)) / area;
  if (u < 0 || w < 0 || u + w > 1) return false;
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
  const matrix = box.axes.map((axis) => placement.axes.map((column) => dot(axis, column)));
  const shift = box.axes.map((axis) => dot(axis, offset));
  const frame = new Float64Array(9);
  let crossings = 0;
  for (let t = 0; t < count; t++) {
    for (let corner = 0; corner < 3; corner++) {
      const at = t * 9 + corner * 3;
      const local: Vec3 = [
        (prototype.triangles[at] as number) * prototype.scale[0],
        (prototype.triangles[at + 1] as number) * prototype.scale[1],
        (prototype.triangles[at + 2] as number) * prototype.scale[2],
      ];
      for (let axis = 0; axis < 3; axis++) frame[corner * 3 + axis] = dot(matrix[axis] as unknown as Vec3, local) + (shift[axis] as number);
    }
    if (!separated(frame, half)) return true;
    if (rayCrosses(frame)) crossings += 1;
  }
  return crossings % 2 === 1;
}
