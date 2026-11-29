/** Hatch pattern lines of line-family patterns (dashes, dots, offsets) clipped to an even-odd region. Pure. */

import type { Vec2 } from '../model/vectors';
import { pointsDiagonal } from './extent';
import { maxOf, minOf } from './arrayExtrema';
import { type HatchFamily } from './hatchPatterns';

export type HatchSegment = [[number, number], [number, number]];

/** Lines of one family across the region at most (coarser scale beyond): same cap as the plain line hatch. */
const MAX_LINES_ACROSS = 300;
/** Drawn segments of one pattern at most (coarser scale beyond). */
const MAX_SEGMENTS = 60_000;
/** Length of a dot (a zero dash), as a fraction of the pattern scale. */
const DOT_LENGTH = 0.01;

interface Frame {
  readonly cos: number;
  readonly sin: number;
}

const frameOf = (radians: number): Frame => ({ cos: Math.cos(radians), sin: Math.sin(radians) });
/** Into the frame rotated by the angle (x along the direction). */
const toFrame = ({ cos, sin }: Frame, [x, y]: Vec2): [number, number] => [x * cos + y * sin, -x * sin + y * cos];
const fromFrame = ({ cos, sin }: Frame, [u, v]: Vec2): [number, number] => [u * cos - v * sin, u * sin + v * cos];

/** Drawn intervals [from, to] of one dash cycle laid along [low, high], starting at `start`. */
function dashIntervals(dashes: readonly number[], period: number, start: number, low: number, high: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const dot = DOT_LENGTH * period;
  for (let cycle = Math.floor((low - start) / period); start + cycle * period <= high; cycle++) {
    let at = start + cycle * period;
    for (const dash of dashes) {
      const length = Math.abs(dash);
      if (dash > 0 && at + length >= low && at <= high) out.push([Math.max(at, low), Math.min(at + length, high)]);
      if (dash === 0 && at >= low && at <= high) out.push([at, at + dot]);
      at += length;
    }
  }
  return out;
}

/** Crossings of the horizontal line `v` with the (frame) loops, sorted: pairs are the inside intervals (even-odd). */
function crossings(loops: ReadonlyArray<ReadonlyArray<[number, number]>>, v: number): number[] {
  const found: number[] = [];
  for (const loop of loops)
    loop.forEach((a, index) => {
      const b = loop[(index + 1) % loop.length] as [number, number];
      if ((a[1] <= v && b[1] > v) || (b[1] <= v && a[1] > v)) found.push(a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    });
  return found.sort((a, b) => a - b);
}

/** Segments of one family at `scale` (pattern coordinates, loops already in them). */
function familySegments(loops: ReadonlyArray<ReadonlyArray<Vec2>>, family: HatchFamily, scale: number): HatchSegment[] {
  const frame = frameOf((family.angle * Math.PI) / 180);
  const local = loops.map((loop) => loop.map((point) => toFrame(frame, point)));
  const vs = local.flatMap((loop) => loop.map(([, v]) => v));
  const [low, high] = [minOf(vs), maxOf(vs)];
  const [shift, step] = [family.delta[0] * scale, family.delta[1] * scale];
  const [u0, v0] = toFrame(frame, [family.origin[0] * scale, family.origin[1] * scale]);
  const period = family.dashes.reduce((sum, dash) => sum + Math.abs(dash), 0) * scale;
  const dashes = family.dashes.map((dash) => dash * scale);
  if (!(Math.abs(step) > 0)) return [];
  const epsilon = 1e-9 * (high - low) + 1e-12;
  const onEdge = (v: number): boolean =>
    local.some((loop) =>
      loop.some((a, i) => Math.abs(a[1] - v) <= epsilon && Math.abs((loop[(i + 1) % loop.length] as [number, number])[1] - v) <= epsilon),
    );
  const [first, last] =
    step > 0
      ? [Math.ceil((low - v0) / step), Math.floor((high - v0) / step)]
      : [Math.ceil((high - v0) / step), Math.floor((low - v0) / step)];
  const segments: HatchSegment[] = [];
  for (let n = first; n <= last; n++) {
    const v = v0 + n * step;
    if (onEdge(v)) continue;
    const xs = crossings(local, v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const [from, to] = [xs[k] as number, xs[k + 1] as number];
      if (!(to - from > 1e-9)) continue;
      const pieces = period > 0 ? dashIntervals(dashes, period, u0 + n * shift, from, to) : [[from, to] as [number, number]];
      for (const [a, b] of pieces) segments.push([fromFrame(frame, [a, v]), fromFrame(frame, [b, v])]);
    }
  }
  return segments;
}

/** Smallest scale at or above `scale` for which the families stay within the line and segment caps over `loops`. */
function cappedScale(loops: ReadonlyArray<ReadonlyArray<Vec2>>, families: readonly HatchFamily[], scale: number): number {
  const diagonal = pointsDiagonal(loops.flat());
  const perScale = (family: HatchFamily): number => Math.max(Math.abs(family.delta[1]), 1e-12);
  let capped = scale;
  for (const family of families) capped = Math.max(capped, diagonal / MAX_LINES_ACROSS / perScale(family));
  let estimate = 0;
  for (const family of families) {
    const period = family.dashes.reduce((sum, dash) => sum + Math.abs(dash), 0);
    const pieces = period > 0 ? (diagonal / (period * capped)) * family.dashes.filter((dash) => dash >= 0).length : 1;
    estimate += (diagonal / (perScale(family) * capped)) * Math.max(1, pieces);
  }
  return estimate > MAX_SEGMENTS ? capped * Math.sqrt(estimate / MAX_SEGMENTS) : capped;
}

/**
 * Pattern lines of `families` (see `hatchPatterns.ts`) at `scale`, rotated by `rotation` (radians) and moved by `origin` (the pattern
 * origin), clipped to the even-odd region of `loops`. A pattern line lying along a boundary edge is dropped. Empty for degenerate input.
 */
export function familyHatch(
  loops: ReadonlyArray<ReadonlyArray<Vec2>>,
  families: readonly HatchFamily[],
  scale: number,
  rotation: number,
  origin: Vec2,
): HatchSegment[] {
  if (!(scale > 0) || !Number.isFinite(rotation) || loops.every((loop) => loop.length < 3)) return [];
  const turn = frameOf(rotation);
  const local = loops.map((loop) => loop.map((point) => toFrame(turn, [point[0] - origin[0], point[1] - origin[1]])));
  const effective = cappedScale(local, families, scale);
  const place = (point: Vec2): [number, number] => {
    const [x, y] = fromFrame(turn, point);
    return [x + origin[0], y + origin[1]];
  };
  return families.flatMap((family) => familySegments(local, family, effective).map(([a, b]): HatchSegment => [place(a), place(b)]));
}
