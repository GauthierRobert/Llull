/** Dash splitting of polylines for renderers that draw plain line segments (the 2D viewport's linetypes). */

import { appendAll } from '../lib/appendAll';

/** Default cap of dashes per call; a pattern finer than the cap over the geometry is drawn solid. */
const MAX_DASHES = 50000;

/** A zero-length dash (dot) is drawn this fraction of the pattern period long, so it shows as a point. */
const DOT_FRACTION = 0.02;

type Point = readonly [number, number, number];

/** Consecutive vertex pairs joined into runs wherever a pair starts where the previous one ended. */
function chains(points: ReadonlyArray<Point>): Point[][] {
  const runs: Point[][] = [];
  for (let at = 0; at + 1 < points.length; at += 2) {
    const [a, b] = [points[at] as Point, points[at + 1] as Point];
    const last = runs[runs.length - 1];
    const end = last?.[last.length - 1];
    if (last !== undefined && end !== undefined && end[0] === a[0] && end[1] === a[1] && end[2] === a[2]) last.push(b);
    else runs.push([a, b]);
  }
  return runs;
}

/**
 * `positions` (flat xyz; a polyline strip, or independent pairs when `pairs`) cut into the dashes of `pattern`
 * ([dash, gap, dash, gap, …], dash 0 = dot), as flat xyz segment pairs. The pattern phase runs on along a strip, and along consecutive pairs that
 * share an endpoint (a chain written as pairs, e.g. a polygon outline); it restarts where a pair does not continue the previous one.
 * @invariant a pattern that is empty, has a non-positive period or would exceed `maxDashes` returns the geometry solid, as pairs
 * @pure
 */
export function dashPositions(
  positions: ReadonlyArray<number>,
  pairs: boolean,
  pattern: ReadonlyArray<number>,
  maxDashes = MAX_DASHES,
): number[] {
  const points: Point[] = [];
  for (let at = 0; at + 2 < positions.length; at += 3)
    points.push([positions[at] as number, positions[at + 1] as number, positions[at + 2] as number]);
  const runs: Point[][] = pairs ? chains(points) : [points];
  const solid = (): number[] => runs.flatMap((run) => run.slice(1).flatMap((end, index) => [...(run[index] as Point), ...end]));
  const period = pattern.reduce((total, length) => total + length, 0);
  if (pattern.length < 2 || !(period > 0) || pattern.some((length) => !(length >= 0) || !Number.isFinite(length))) return solid();
  const elements = pattern.map((length, index) => (index % 2 === 0 && length === 0 ? period * DOT_FRACTION : length));
  const out: number[] = [];
  for (const run of runs) {
    let [phase, left] = [0, elements[0] as number];
    for (let index = 0; index + 1 < run.length; index++) {
      const [a, b] = [run[index] as Point, run[index + 1] as Point];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const at = (distance: number): Point => [
        a[0] + ((b[0] - a[0]) * distance) / length,
        a[1] + ((b[1] - a[1]) * distance) / length,
        a[2] + ((b[2] - a[2]) * distance) / length,
      ];
      let walked = 0;
      while (walked < length) {
        const end = Math.min(length, walked + left);
        if (phase % 2 === 0) {
          appendAll(out, at(walked));
          appendAll(out, at(end));
        }
        if (out.length / 6 > maxDashes) return solid();
        // A step below the float resolution of the position ends the element (it could never advance).
        left = end > walked ? left - (end - walked) : 0;
        walked = end;
        if (left <= period * 1e-12) {
          phase = (phase + 1) % elements.length;
          left = elements[phase] as number;
          // A zero-length gap would never advance: skip to the next element.
          if (left <= 0) {
            phase = (phase + 1) % elements.length;
            left = elements[phase] as number;
          }
        }
      }
    }
  }
  return out;
}
