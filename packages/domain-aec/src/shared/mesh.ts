/**
 * Watertight prism meshes: a planar outline (with holes) swept straight between two placements. Used for slabs with openings, steel
 * members, pipes and cladding panels.
 */

import type { MeshData, Vec2, Vec3 } from '@core/model/types';
import { triangulatePolygon } from '@lib/triangulate';
import { toCounterClockwise } from '@lib/polygon';
import { add3, cross3, dot3, normalize3OrZero, scale3, sub3 } from '@lib/vec3';
import { appendAll } from '@lib/appendAll';

/**
 * The mesh with arrays of exactly their length: arrays grown by push / append keep up to 50 % spare capacity, which at 10^5 display bodies is
 * hundreds of MB of heap (S3P-PRJ-09). `slice` copies to an exact-size backing store.
 */
export const exactMesh = (positions: number[], indices: number[]): MeshData => ({ positions: positions.slice(), indices: indices.slice() });

type Triangulation = ReturnType<typeof triangulatePolygon>;

const TRIANGULATION_CACHE_LIMIT = 512;
const triangulations = new Map<string, Triangulation>();
/** Hole-free outlines by array identity: the segments of one run share their outline array (outlines are never mutated after they are passed in). */
const byOutline = new WeakMap<object, Triangulation>();
const counterClockwise = new WeakMap<object, Vec2[]>();

/** Outline coordinates as a key: the triangulation depends on nothing else (a section outline is shared by thousands of members). */
function outlineKey(outer: ReadonlyArray<Vec2>, holes: ReadonlyArray<ReadonlyArray<Vec2>>): string {
  let key = '';
  for (const point of outer) key += `${point[0]},${point[1]};`;
  for (const hole of holes) {
    key += '|';
    for (const point of hole) key += `${point[0]},${point[1]};`;
  }
  return key;
}

/** `triangulatePolygon` reused for an outline already triangulated (read-only result: callers only read the vertices and triangles). */
function triangulateCached(outer: ReadonlyArray<Vec2>, holes: ReadonlyArray<ReadonlyArray<Vec2>>): Triangulation {
  if (holes.length === 0) {
    const same = byOutline.get(outer);
    if (same !== undefined) return same;
    const result = triangulateByKey(outer, holes);
    byOutline.set(outer, result);
    return result;
  }
  return triangulateByKey(outer, holes);
}

function triangulateByKey(outer: ReadonlyArray<Vec2>, holes: ReadonlyArray<ReadonlyArray<Vec2>>): Triangulation {
  const key = outlineKey(outer, holes);
  const known = triangulations.get(key);
  if (known !== undefined) return known;
  const fresh = triangulatePolygon(outer, holes);
  if (triangulations.size >= TRIANGULATION_CACHE_LIMIT) triangulations.clear();
  triangulations.set(key, fresh);
  return fresh;
}

/**
 * Builds the prism of `outer` minus `holes`. `place(point, side)` maps a local outline point to world space at the start (side 0) or end
 * (side 1) of the sweep; the local frame must be right-handed with the sweep direction as +z so caps and sides face outward.
 * @returns null when the outline cannot be triangulated
 */
export function prismMesh(
  outer: ReadonlyArray<Vec2>,
  holes: ReadonlyArray<ReadonlyArray<Vec2>>,
  place: (point: Vec2, side: 0 | 1) => Vec3,
): MeshData | null {
  const { vertices, triangles, complete } = triangulateCached(outer, holes);
  if (!complete) return null;
  const count = vertices.length;
  const ringLengths = [outer.length, ...holes.map((hole) => hole.length)];
  const positions = new Array<number>(count * 6);
  let at = 0;
  for (const side of [1, 0] as const)
    for (const point of vertices) {
      const placed = place(point, side);
      positions[at++] = placed[0];
      positions[at++] = placed[1];
      positions[at++] = placed[2];
    }
  const indices = new Array<number>(triangles.length * 6 + count * 6);
  let used = 0;
  for (const [a, b, c] of triangles) {
    indices[used++] = a;
    indices[used++] = b;
    indices[used++] = c;
    indices[used++] = c + count;
    indices[used++] = b + count;
    indices[used++] = a + count;
  }
  let ringStart = 0;
  for (const ringLength of ringLengths) {
    for (let index = 0; index < ringLength; index++) {
      const current = ringStart + index;
      const next = ringStart + ((index + 1) % ringLength);
      indices[used++] = current + count;
      indices[used++] = next + count;
      indices[used++] = next;
      indices[used++] = current + count;
      indices[used++] = next;
      indices[used++] = current;
    }
    ringStart += ringLength;
  }
  return { positions, indices };
}

/**
 * Loft between two outlines of the same topology (same ring count and lengths): `start` outline at side 0, `end` outline at side 1 (the triangulation of the start outline is reused).
 * @returns null when the start outline cannot be triangulated or the rings differ
 */
export function loftMesh(
  startOuter: ReadonlyArray<Vec2>,
  startHoles: ReadonlyArray<ReadonlyArray<Vec2>>,
  endOuter: ReadonlyArray<Vec2>,
  endHoles: ReadonlyArray<ReadonlyArray<Vec2>>,
  placeStart: (point: Vec2) => Vec3,
  placeEnd: (point: Vec2) => Vec3,
): MeshData | null {
  if (
    endOuter.length !== startOuter.length ||
    endHoles.length !== startHoles.length ||
    endHoles.some((hole, k) => hole.length !== (startHoles[k] as ReadonlyArray<Vec2>).length)
  )
    return null;
  const { vertices, triangles, complete } = triangulateCached(startOuter, startHoles);
  if (!complete) return null;
  const count = vertices.length;
  const endVertices: Vec2[] = [...endOuter, ...endHoles.flat()];
  if (endVertices.length !== count) return null;
  const positions: number[] = [];
  for (const point of endVertices) appendAll(positions, placeEnd(point));
  for (const point of vertices) appendAll(positions, placeStart(point));
  const indices: number[] = [];
  for (const [a, b, c] of triangles) indices.push(a, b, c, c + count, b + count, a + count);
  let ringStart = 0;
  for (const ringLength of [startOuter.length, ...startHoles.map((hole) => hole.length)]) {
    for (let index = 0; index < ringLength; index++) {
      const current = ringStart + index;
      const next = ringStart + ((index + 1) % ringLength);
      indices.push(current + count, next + count, next, current + count, next, current);
    }
    ringStart += ringLength;
  }
  return exactMesh(positions, indices);
}

export interface SweepFrame {
  /** Local x axis (section width). */
  readonly u: Vec3;
  /** Local y axis (section depth). */
  readonly v: Vec3;
  /** Unit sweep direction. */
  readonly d: Vec3;
  readonly length: number;
}

/**
 * Member frame: the section depth (v) points "up" (+Z projected off the axis) for horizontal and sloped members, and along +X for vertical
 * members; `roll` then rotates the section about the axis.
 * @returns null for a zero-length axis
 */
export function sweepFrame(start: Vec3, end: Vec3, roll = 0): SweepFrame | null {
  const delta = sub3(end, start);
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (length === 0) return null;
  const d = scale3(delta, 1 / length);
  const reference: Vec3 = Math.abs(d[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  const up = normalize3OrZero(add3(reference, scale3(d, -dot3(reference, d))));
  const side = cross3(up, d);
  const [cos, sin] = [Math.cos(roll), Math.sin(roll)];
  const u = add3(scale3(side, cos), scale3(up, -sin));
  const v = add3(scale3(side, sin), scale3(up, cos));
  return { u, v, d, length };
}

/** Sweeps an outline (local units scaled by `factor`) from `start` to `end`. */
export function sweepMesh(
  outer: ReadonlyArray<Vec2>,
  holes: ReadonlyArray<ReadonlyArray<Vec2>>,
  start: Vec3,
  end: Vec3,
  roll: number,
  factor: number,
): MeshData | null {
  const frame = sweepFrame(start, end, roll);
  if (!frame) return null;
  let ccwOuter = counterClockwise.get(outer);
  if (ccwOuter === undefined) counterClockwise.set(outer, (ccwOuter = toCounterClockwise(outer)));
  return prismMesh(ccwOuter, holes, ([x, y], side) =>
    add3(add3(side === 0 ? start : end, scale3(frame.u, x * factor)), scale3(frame.v, y * factor)),
  );
}

/** Sweeps from the `startOutline` section at `start` to the `endOutline` section at `end` (tapered members; both outlines counter-clockwise rings of equal topology, local units scaled by `factor`). */
export function sweepTaperedMesh(
  startOutline: { outer: ReadonlyArray<Vec2>; holes: ReadonlyArray<ReadonlyArray<Vec2>> },
  endOutline: { outer: ReadonlyArray<Vec2>; holes: ReadonlyArray<ReadonlyArray<Vec2>> },
  start: Vec3,
  end: Vec3,
  roll: number,
  factor: number,
): MeshData | null {
  const frame = sweepFrame(start, end, roll);
  if (!frame) return null;
  const place =
    (origin: Vec3) =>
    ([x, y]: Vec2): Vec3 =>
      add3(add3(origin, scale3(frame.u, x * factor)), scale3(frame.v, y * factor));
  return loftMesh(
    toCounterClockwise(startOutline.outer),
    startOutline.holes,
    toCounterClockwise(endOutline.outer),
    endOutline.holes,
    place(start),
    place(end),
  );
}
