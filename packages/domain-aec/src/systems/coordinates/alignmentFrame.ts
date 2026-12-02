/** Alignment frame maths (TR-SVC-13): station / offset <-> world along a start point, azimuth and line / circular-arc segments, then a tangent straight. Pure, mm. */

import type { Vec2 } from '@core/model/vectors';
import type { AlignmentFrame } from './model';

interface Element {
  readonly start: Vec2;
  /** Heading at the start, radians counter-clockwise from +X. */
  readonly heading: number;
  readonly startStation: number;
  readonly length: number;
  /** 0 = straight, +1 left arc, -1 right arc. */
  readonly turn: 0 | 1 | -1;
  readonly radius: number;
}

const TWO_PI = Math.PI * 2;
const EPSILON = 1e-9;

const centreOf = (e: Element): Vec2 => [
  e.start[0] - e.turn * e.radius * Math.sin(e.heading),
  e.start[1] + e.turn * e.radius * Math.cos(e.heading),
];

/** Centreline point and heading at distance `along` (0..length, or beyond for the straight tail) of `e`. */
function pointAlong(e: Element, along: number): { readonly point: Vec2; readonly heading: number } {
  if (e.turn === 0)
    return { point: [e.start[0] + along * Math.cos(e.heading), e.start[1] + along * Math.sin(e.heading)], heading: e.heading };
  const centre = centreOf(e);
  const sweep = along / e.radius;
  const angle = e.heading - (e.turn * Math.PI) / 2 + e.turn * sweep;
  return { point: [centre[0] + e.radius * Math.cos(angle), centre[1] + e.radius * Math.sin(angle)], heading: e.heading + e.turn * sweep };
}

/** The elements of `frame`: its segments, then an unbounded tangent straight. */
function elementsOf(frame: Pick<AlignmentFrame, 'start' | 'startStation' | 'azimuthDeg' | 'segments'>): Element[] {
  const elements: Element[] = [];
  let [start, heading, station] = [frame.start, Math.PI / 2 - (frame.azimuthDeg * Math.PI) / 180, frame.startStation];
  const add = (element: Omit<Element, 'start' | 'heading' | 'startStation'>): void => {
    const current: Element = { start, heading, startStation: station, ...element };
    elements.push(current);
    if (Number.isFinite(element.length)) {
      const end = pointAlong(current, element.length);
      [start, heading, station] = [end.point, end.heading, station + element.length];
    }
  };
  for (const segment of frame.segments)
    add(
      segment.kind === 'line'
        ? { length: segment.length, turn: 0, radius: 0 }
        : { length: segment.length, turn: segment.turn === 'left' ? 1 : -1, radius: segment.radius },
    );
  add({ length: Infinity, turn: 0, radius: 0 });
  return elements;
}

/** World plan point of `station` and `offset` (positive right of travel), or null before the start station. */
export function alignmentToWorld(frame: AlignmentFrame, station: number, offset: number): Vec2 | null {
  const along = station - frame.startStation;
  if (!(along >= 0) || !Number.isFinite(offset)) return null;
  const element = elementsOf(frame).find((candidate) => along <= candidate.startStation - frame.startStation + candidate.length);
  if (element === undefined) return null;
  const { point, heading } = pointAlong(element, along - (element.startStation - frame.startStation));
  return [point[0] + offset * Math.sin(heading), point[1] - offset * Math.cos(heading)];
}

/** Distance along `e` of the centreline point nearest `xy` (clamped to the element). */
function nearestAlong(e: Element, xy: Vec2): number {
  if (e.turn === 0) {
    const along = (xy[0] - e.start[0]) * Math.cos(e.heading) + (xy[1] - e.start[1]) * Math.sin(e.heading);
    return Math.min(Math.max(along, 0), e.length);
  }
  const centre = centreOf(e);
  const angle0 = e.heading - (e.turn * Math.PI) / 2;
  const relative = ((((Math.atan2(xy[1] - centre[1], xy[0] - centre[0]) - angle0) * e.turn) % TWO_PI) + TWO_PI) % TWO_PI;
  const sweep = e.length / e.radius;
  if (relative <= sweep) return relative * e.radius;
  return relative - sweep < TWO_PI - relative ? e.length : 0;
}

export interface StationOffset {
  readonly station: number;
  readonly offset: number;
}

/** Station and signed offset (positive right) of the centreline point nearest `xy`; null before the start station. */
export function alignmentFromWorld(frame: AlignmentFrame, xy: Vec2): StationOffset | null {
  let best: { readonly element: Element; readonly along: number; readonly distance: number } | undefined;
  for (const element of elementsOf(frame)) {
    const along = nearestAlong(element, xy);
    const { point } = pointAlong(element, along);
    const distance = Math.hypot(xy[0] - point[0], xy[1] - point[1]);
    if (best === undefined || distance < best.distance - EPSILON) best = { element, along, distance };
  }
  if (best === undefined) return null;
  const { point, heading } = pointAlong(best.element, best.along);
  if (best.element.startStation === frame.startStation && best.along === 0) {
    const behind = (xy[0] - point[0]) * Math.cos(heading) + (xy[1] - point[1]) * Math.sin(heading);
    if (behind < -EPSILON) return null;
  }
  return {
    station: best.element.startStation + best.along,
    offset: (xy[0] - point[0]) * Math.sin(heading) - (xy[1] - point[1]) * Math.cos(heading),
  };
}

/** Length of the segments (the part before the tangent tail). */
export const segmentsLength = (segments: AlignmentFrame['segments']): number =>
  segments.reduce((total, segment) => total + segment.length, 0);
