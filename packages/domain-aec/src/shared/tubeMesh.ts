/**
 * Mitred tubes: a planar outline (with holes) swept along a polyline. Consecutive segments meet on the bisector plane of their directions,
 * so the tube is ONE closed manifold body (every welded edge used exactly twice) with no overlapping lumps at the corners.
 */

import { exactMesh } from './mesh';
import type { MeshData, Vec2, Vec3 } from '@core/model/types';
import { triangulatePolygon } from '@lib/triangulate';
import { toCounterClockwise } from '@lib/polygon';
import { add3, cross3, dot3, len3, normalize3OrZero, scale3, sub3 } from '@lib/vec3';
import { appendAll } from '@lib/appendAll';
import { sweepFrame } from './mesh';

interface Frame {
  readonly u: Vec3;
  readonly v: Vec3;
  readonly d: Vec3;
}

/** Joints turning further than this (cos of the turn angle) are not mitred: the mitre would be a spike. */
const SHARPEST_TURN = -0.5;
const DEGENERATE = 1e-9;

function rotate(vector: Vec3, axis: Vec3, cos: number, sin: number): Vec3 {
  return add3(add3(scale3(vector, cos), scale3(cross3(axis, vector), sin)), scale3(axis, dot3(axis, vector) * (1 - cos)));
}

/** Frame of the next segment: the previous one under the minimal rotation taking its direction onto `d` (sections then match at the joint). */
function turned(frame: Frame, d: Vec3): Frame {
  const axisRaw = cross3(frame.d, d);
  const sin = len3(axisRaw);
  if (sin < DEGENERATE) return { ...frame, d };
  const axis = scale3(axisRaw, 1 / sin);
  const cos = dot3(frame.d, d);
  return { u: rotate(frame.u, axis, cos, sin), v: rotate(frame.v, axis, cos, sin), d };
}

/** Segment frames along `points` (segments between consecutive points), or null for a zero-length segment. */
function segmentFrames(points: ReadonlyArray<Vec3>): Frame[] | null {
  const first = sweepFrame(points[0] as Vec3, points[1] as Vec3, 0);
  if (first === null) return null;
  const frames: Frame[] = [first];
  for (let index = 1; index < points.length - 1; index++) {
    const next = sweepFrame(points[index] as Vec3, points[index + 1] as Vec3, 0);
    if (next === null) return null;
    frames.push(turned(frames[index - 1] as Frame, next.d));
  }
  return frames;
}

type Layout = { readonly sections: Vec3[][] } | { readonly breakAt: number };

/** Section vertices at each of the `count` joints (a closed tube has no end joints); `breakAt` names the joint where the chain cannot be mitred. */
function layOut(points: ReadonlyArray<Vec3>, local: ReadonlyArray<Vec2>, factor: number, closed: boolean): Layout {
  const count = closed ? points.length - 1 : points.length;
  const frames = segmentFrames(points);
  if (frames === null) return { breakAt: 0 };
  const segments = frames.length;
  if (closed) {
    const around = turned(frames[segments - 1] as Frame, (frames[0] as Frame).d);
    const drift = len3(sub3(around.u, (frames[0] as Frame).u)) + len3(sub3(around.v, (frames[0] as Frame).v));
    if (drift > 1e-6) return { breakAt: 0 };
  }
  const sections: Vec3[][] = [];
  for (let index = 0; index < count; index++) {
    const incoming = frames[closed ? (index + segments - 1) % segments : Math.max(0, index - 1)] as Frame;
    const outgoing = frames[index % segments] as Frame;
    const interior = closed || (index > 0 && index < count - 1);
    if (interior && dot3(incoming.d, outgoing.d) < SHARPEST_TURN) return { breakAt: index };
    const normal = interior ? normalize3OrZero(add3(incoming.d, outgoing.d)) : outgoing.d;
    const frame = index === count - 1 && !closed ? incoming : outgoing;
    sections.push(
      local.map(([x, y]) => {
        const flat = add3(scale3(frame.u, x * factor), scale3(frame.v, y * factor));
        const slide = interior ? -dot3(flat, normal) / dot3(frame.d, normal) : 0;
        return add3(add3(points[index] as Vec3, flat), scale3(frame.d, slide));
      }),
    );
  }
  return { sections };
}

/** Index of the first segment whose longitudinal edges are not all positive (thick section on a short segment), or -1. */
function crossedSegment(points: ReadonlyArray<Vec3>, sections: ReadonlyArray<ReadonlyArray<Vec3>>, closed: boolean): number {
  const segments = closed ? sections.length : sections.length - 1;
  for (let index = 0; index < segments; index++) {
    const [from, to] = [points[index] as Vec3, points[index + 1] as Vec3];
    const length = len3(sub3(to, from));
    const direction = scale3(sub3(to, from), 1 / length);
    const [a, b] = [sections[index] as Vec3[], sections[(index + 1) % sections.length] as Vec3[]];
    if (a.some((vertex, k) => dot3(sub3(b[k] as Vec3, vertex), direction) < 1e-6 * length)) return index;
  }
  return -1;
}

function tube(
  outer: ReadonlyArray<Vec2>,
  holes: ReadonlyArray<ReadonlyArray<Vec2>>,
  sections: ReadonlyArray<ReadonlyArray<Vec3>>,
  closed: boolean,
): MeshData | null {
  const { vertices, triangles, complete } = triangulatePolygon(outer, holes);
  if (!complete) return null;
  const count = vertices.length;
  const positions: number[] = [];
  for (const ring of sections) for (const vertex of ring) appendAll(positions, vertex);
  const last = (sections.length - 1) * count;
  const indices: number[] = [];
  if (!closed) for (const [a, b, c] of triangles) indices.push(a, c, b, a + last, b + last, c + last);
  const bays = closed ? sections.length : sections.length - 1;
  const rings = [outer.length, ...holes.map((hole) => hole.length)];
  for (let bay = 0; bay < bays; bay++) {
    const [start, end] = [bay * count, ((bay + 1) % sections.length) * count];
    let ringStart = 0;
    for (const ringLength of rings) {
      for (let index = 0; index < ringLength; index++) {
        const current = ringStart + index;
        const next = ringStart + ((index + 1) % ringLength);
        indices.push(current + start, next + start, next + end, current + start, next + end, current + end);
      }
      ringStart += ringLength;
    }
  }
  return exactMesh(positions, indices);
}

/** Gap left where a hollow ring is cut open, in the units of the points. */
const RING_GAP = 1e-3;

/**
 * A closed hollow ring has no end caps, so its bore would be a second, disconnected shell (a void): read as an inside-out body by other tools.
 * It is cut open in the middle of its first segment instead: one open tube whose two end caps face each other across a thin gap.
 */
function openedRing(chain: ReadonlyArray<Vec3>): Vec3[] {
  const [first, second] = [chain[0] as Vec3, chain[1] as Vec3];
  const length = len3(sub3(second, first));
  const gap = Math.min(RING_GAP * Math.max(1, length), length / 4);
  const direction = scale3(sub3(second, first), 1 / length);
  const middle = add3(first, scale3(direction, length / 2));
  return [add3(middle, scale3(direction, gap / 2)), ...chain.slice(1, -1), first, add3(middle, scale3(direction, -gap / 2))];
}

/**
 * Sweeps the outline (local units scaled by `factor`) along `points` as ONE mitred tube (closed ring when `closed`: the last point repeats the
 * first; a ring of a hollow section is cut open with a thin gap, see `openedRing`). The section keeps its orientation through turns (minimal rotation), starting from `sweepFrame` of the first segment. A chain that
 * cannot be one body (a turn sharper than 120 degrees, a segment too short for the section, an unclosable ring) is cut there and each piece
 * is its own tube. Consecutive duplicate points are dropped.
 */
export function sweepPolyline(
  outer: ReadonlyArray<Vec2>,
  holes: ReadonlyArray<ReadonlyArray<Vec2>>,
  points: ReadonlyArray<Vec3>,
  factor: number,
  closed = false,
): MeshData[] {
  const chain = points.filter((point, index) => index === 0 || len3(sub3(point, points[index - 1] as Vec3)) > 0);
  if (chain.length < 2) return [];
  const local = toCounterClockwise(outer);
  const flat = [...local, ...holes.flat()];
  const ring = closed && chain.length >= 4 && len3(sub3(chain[0] as Vec3, chain[chain.length - 1] as Vec3)) === 0;
  if (ring && holes.length > 0) return sweepPolyline(outer, holes, openedRing(chain), factor);
  const whole = ring ? layOut(chain, flat, factor, true) : null;
  if (whole !== null && 'sections' in whole && crossedSegment(chain, whole.sections, true) < 0) {
    const mesh = tube(local, holes, whole.sections, true);
    return mesh === null ? [] : [mesh];
  }
  const open = layOut(chain, flat, factor, false);
  const cut = 'breakAt' in open ? open.breakAt : crossedSegment(chain, open.sections, false);
  if ('sections' in open && cut < 0) {
    const mesh = tube(local, holes, open.sections, false);
    return mesh === null ? [] : [mesh];
  }
  if (chain.length < 3) return [];
  const at = Math.min(Math.max(cut, 1), chain.length - 2);
  return [...sweepPolyline(outer, holes, chain.slice(0, at + 1), factor), ...sweepPolyline(outer, holes, chain.slice(at), factor)];
}
