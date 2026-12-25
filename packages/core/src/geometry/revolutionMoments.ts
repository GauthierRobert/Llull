/**
 * Volume integrals of a revolution solid ∭ 1, x, x², xy ... dV about its own axis, from the moments ∬ r^p z^q dA of its profile: exact for polygon
 * and curved profiles. A profile that crosses the axis sweeps some space twice: the solid is the union of what its r > 0 part and its r < 0 part
 * (half a turn ahead) sweep, so the doubly swept share is subtracted once (inclusion - exclusion).
 */

import type { CurveSegment } from '../model/curve';
import type { RevolutionEntity, Vec2 } from '../model/types';
import { elementAt } from '../lib/elementAt';
import { powInt } from '../lib/powInt';
import { segmentPoint } from './curveSegments';
import { GAUSS_3, chainMoment } from './chainMoments';

/** ∭ 1, u, v, z, u², v², z², uv, uz, vz dV; u = r cos φ, v = r sin φ, z along the axis. */
export interface AxisIntegrals {
  readonly volume: number;
  readonly first: readonly [number, number, number];
  readonly second: readonly [number, number, number, number, number, number];
  /** False when curved edges crossing the axis were integrated on chords. */
  readonly exact: boolean;
}

/** ∬ r^p z^q dA of a planar region with r >= 0, for the exponents a revolution needs. */
interface RadialMoments {
  readonly r: number;
  readonly rr: number;
  readonly rz: number;
  readonly rrr: number;
  readonly rrz: number;
  readonly rzz: number;
}

/** A profile point nearer to the axis than this (document units) lies on it. */
const ON_AXIS = 1e-9;
/** Chords per curved segment of a profile that crosses the axis: area error (2π / 512)² / 6 = 2.5e-5 for a half circle. */
const CROSSING_CHORDS = 256;

type Moment = (p: number, q: number) => number;

const radialMoments = (moment: Moment): RadialMoments => ({
  r: moment(1, 0),
  rr: moment(2, 0),
  rz: moment(1, 1),
  rrr: moment(3, 0),
  rrz: moment(2, 1),
  rzz: moment(1, 2),
});

/** Integrals of `m` swept from `from` to `to` (radians), times `sign`, added to `sum`. */
function addSector(sum: number[], m: RadialMoments, from: number, to: number, sign: number): void {
  const turn = to - from;
  const [cos, sin] = [Math.sin(to) - Math.sin(from), Math.cos(from) - Math.cos(to)];
  const double = (Math.sin(2 * to) - Math.sin(2 * from)) / 4;
  const values = [
    turn * m.r,
    cos * m.rr,
    sin * m.rr,
    turn * m.rz,
    (turn / 2 + double) * m.rrr,
    (turn / 2 - double) * m.rrr,
    turn * m.rzz,
    ((Math.cos(2 * from) - Math.cos(2 * to)) / 4) * m.rrr,
    cos * m.rrz,
    sin * m.rrz,
  ];
  values.forEach((value, i) => (sum[i] = elementAt(sum, i) + sign * value));
}

function integralsOf(sum: readonly number[], exact: boolean): AxisIntegrals {
  const at = (i: number): number => elementAt(sum, i);
  return { volume: at(0), first: [at(1), at(2), at(3)], second: [at(4), at(5), at(6), at(7), at(8), at(9)], exact };
}

/** Straight segments of the closed chain; curved ones as `CROSSING_CHORDS` chords. */
function chords(curves: ReadonlyArray<CurveSegment<Vec2>>): Array<readonly [Vec2, Vec2]> {
  return curves.flatMap((segment) => {
    const steps = segment.type === 'line' ? 1 : CROSSING_CHORDS;
    const at = (k: number): Vec2 => {
      const [x, y] = segmentPoint(segment, k / steps);
      return [x, y];
    };
    return Array.from({ length: steps }, (_, k): readonly [Vec2, Vec2] => [at(k), at(k + 1)]);
  });
}

interface Edge {
  readonly low: number;
  readonly high: number;
  /** x = `x0` + `slope` · y. */
  readonly x0: number;
  readonly slope: number;
}

/** The heights where the interval pattern of the profile, folded about the axis, may change: vertices, axis crossings, crossings of an edge with a mirrored one. */
function eventHeights(edges: readonly Edge[]): number[] {
  const heights = edges.flatMap((edge) => [edge.low, edge.high]);
  const cross = (x: number, slope: number, low: number, high: number): void => {
    const y = -x / slope;
    if (y > low && y < high) heights.push(y);
  };
  const sorted = [...edges].sort((a, b) => a.low - b.low);
  sorted.forEach((a, i) => {
    cross(a.x0, a.slope, a.low, a.high);
    for (let k = i + 1; k < sorted.length; k++) {
      const b = elementAt(sorted, k);
      if (b.low >= a.high) break;
      cross(a.x0 + b.x0, a.slope + b.slope, b.low, Math.min(a.high, b.high));
    }
  });
  return [...new Set(heights)].sort((a, b) => a - b);
}

type Interval = readonly [number, number];

/** Moments of the r > 0 part, of the mirrored r < 0 part, and of what both cover, of a profile crossing the axis. */
function foldedMoments(curves: ReadonlyArray<CurveSegment<Vec2>>): readonly [RadialMoments, RadialMoments, RadialMoments] {
  const edges = chords(curves).flatMap(([[x1, y1], [x2, y2]]): Edge[] => {
    if (y1 === y2) return [];
    const slope = (x2 - x1) / (y2 - y1);
    return [{ low: Math.min(y1, y2), high: Math.max(y1, y2), slope, x0: x1 - slope * y1 }];
  });
  const heights = eventHeights(edges);
  const sums = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()] as const;
  const exponents = [
    [1, 0],
    [2, 0],
    [1, 1],
    [3, 0],
    [2, 1],
    [1, 2],
  ] as const;
  const add = (sum: Map<string, number>, [a, b]: Interval, y: number, weight: number): void => {
    for (const [p, q] of exponents)
      sum.set(`${p}${q}`, (sum.get(`${p}${q}`) ?? 0) + ((weight * (powInt(b, p + 1) - powInt(a, p + 1))) / (p + 1)) * powInt(y, q));
  };
  const sorted = [...edges].sort((a, b) => a.low - b.low);
  let active: Edge[] = [];
  let next = 0;
  for (let k = 0; k + 1 < heights.length; k++) {
    const [low, high] = [elementAt(heights, k), elementAt(heights, k + 1)];
    for (; next < sorted.length && elementAt(sorted, next).low <= low; next++) active.push(elementAt(sorted, next));
    active = active.filter((edge) => edge.high > low);
    // the slab integrands have degree 4 at most
    for (const [t, w] of GAUSS_3) {
      const y = low + (high - low) * t;
      const weight = w * (high - low);
      const xs = active.map((edge) => edge.x0 + edge.slope * y).sort((a, b) => a - b);
      const [right, left]: [Interval[], Interval[]] = [[], []];
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const [a, b] = [elementAt(xs, i), elementAt(xs, i + 1)];
        if (b > 0) right.push([Math.max(a, 0), b]);
        if (a < 0) left.push([Math.max(-b, 0), -a]);
      }
      for (const span of right) add(sums[0], span, y, weight);
      for (const span of left) add(sums[1], span, y, weight);
      for (const [a, b] of right)
        for (const [c, d] of left) if (Math.max(a, c) < Math.min(b, d)) add(sums[2], [Math.max(a, c), Math.min(b, d)], y, weight);
    }
  }
  const of = (sum: Map<string, number>): RadialMoments => radialMoments((p, q) => sum.get(`${p}${q}`) ?? 0);
  return [of(sums[0]), of(sums[1]), of(sums[2])];
}

/** Closed chain of a profile: its exact curves, else its polygon. */
export function profileChain(e: {
  readonly profile: ReadonlyArray<readonly [number, number]>;
  readonly curves?: ReadonlyArray<CurveSegment<Vec2>> | undefined;
}): ReadonlyArray<CurveSegment<Vec2>> {
  return (
    e.curves ??
    e.profile.map(([x, y], i): CurveSegment<Vec2> => {
      const [x2, y2] = elementAt(e.profile, (i + 1) % e.profile.length);
      return {
        type: 'line',
        points: [
          [x, y],
          [x2, y2],
        ],
      };
    })
  );
}

/** True when the profile lies on both sides of the revolution axis. */
export const crossesAxis = (profile: ReadonlyArray<readonly [number, number]>): boolean =>
  profile.some(([x]) => x < -ON_AXIS) && profile.some(([x]) => x > ON_AXIS);

/** Volume integrals of the solid swept by a profile (r = x, z = y) turned by `angle` radians from φ = 0. */
export function revolutionIntegrals(e: Pick<RevolutionEntity, 'profile' | 'curves'> & { readonly angle?: number }): AxisIntegrals {
  const angle = Math.min(e.angle ?? 2 * Math.PI, 2 * Math.PI);
  const chain = profileChain(e);
  const sum = new Array<number>(10).fill(0);
  if (!crossesAxis(e.profile)) {
    const mirrored = e.profile.some(([x]) => x < -ON_AXIS);
    const winding = Math.sign(chainMoment(chain, 0, 0));
    // a profile on the r < 0 side is its mirror image half a turn ahead: r = -x
    const moments = radialMoments((p, q) => winding * (mirrored && p % 2 === 1 ? -1 : 1) * chainMoment(chain, p, q));
    const start = mirrored ? Math.PI : 0;
    addSector(sum, moments, start, start + angle, 1);
    return integralsOf(sum, true);
  }
  const [right, left, both] = foldedMoments(chain);
  addSector(sum, right, 0, angle, 1);
  addSector(sum, left, Math.PI, Math.PI + angle, 1);
  if (angle > Math.PI) {
    addSector(sum, both, 0, angle - Math.PI, -1);
    addSector(sum, both, Math.PI, angle, -1);
  }
  return integralsOf(
    sum,
    chain.every((segment) => segment.type === 'line'),
  );
}
