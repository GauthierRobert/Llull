/** Mesh-side joining of a railing's per-bay runs (06 STA M3): one prism per straight stretch, one mitred tube per uninterrupted chain. */

import type { Vec3 } from '@core/model/types';
import type { RailRun } from './railingLayout';

const COLLINEAR = 1e-9;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);

function continues(run: RailRun, next: RailRun): boolean {
  const gap = length(sub(next.from, run.to));
  const [a, b] = [sub(run.to, run.from), sub(next.to, next.from)];
  const [la, lb] = [length(a), length(b)];
  if (la === 0 || lb === 0 || gap > COLLINEAR * Math.max(1, la, lb)) return false;
  const cross = length([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return dot > 0 && cross <= COLLINEAR * la * lb;
}

/**
 * Consecutive runs that continue each other in a straight line become one run, so a rail is not a chain of bay prisms whose end caps
 * coincide (internal faces: a non-manifold body in 3MF / STL consumers). Runs that turn a corner or leave a gap stay separate.
 */
export function joinStraightRuns(runs: ReadonlyArray<RailRun>): RailRun[] {
  const joined: RailRun[] = [];
  for (const run of runs) {
    const last = joined[joined.length - 1];
    if (last !== undefined && continues(last, run)) joined[joined.length - 1] = { from: last.from, to: run.to };
    else joined.push({ from: run.from, to: run.to });
  }
  return joined;
}

/** A continuous polyline of rail centreline; `closed` repeats the first point last (a ring). */
export interface RailChain {
  readonly points: Vec3[];
  readonly closed: boolean;
}

/**
 * Straight runs that end where the next begins (a corner of the path) form one chain, so the rail is meshed as one mitred tube instead of
 * prisms overlapping at the corner. A gap (opening) starts a new chain; a chain that returns to its start is closed.
 */
export function railChains(runs: ReadonlyArray<RailRun>): RailChain[] {
  const chains: Vec3[][] = [];
  for (const run of joinStraightRuns(runs)) {
    const chain = chains[chains.length - 1];
    const end = chain?.[chain.length - 1];
    const scale = Math.max(1, length(sub(run.to, run.from)));
    if (chain !== undefined && end !== undefined && length(sub(run.from, end)) <= COLLINEAR * scale) chain.push(run.to);
    else chains.push([run.from, run.to]);
  }
  return chains.map((points) => {
    const [first, last] = [points[0] as Vec3, points[points.length - 1] as Vec3];
    const closed = points.length >= 4 && length(sub(first, last)) <= COLLINEAR * Math.max(1, length(sub(points[1] as Vec3, first)));
    return { points: closed ? [...points.slice(0, -1), first] : points, closed };
  });
}
