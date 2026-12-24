// Pure maths of the transform gizmo: screen-space hit testing, the angle swept by a rotate drag, scale factors and the live readout.

import type { Vec3 } from '@core/model/types';
import { cross3, dot3 } from '@lib/vec3';
import type { HandleId, HandleShape } from './gizmoLayout';

export type Point2 = readonly [number, number];

/** Pixels around a line handle / the centre that still grab it. */
export const GRAB_PX = 10;
const CENTER_GRAB_PX = 11;

export function distanceToSegment(point: Point2, a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq < 1e-12 ? 0 : Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dy * t);
}

export function insidePolygon(point: Point2, polygon: readonly Point2[]): boolean {
  let inside = false;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length] ?? a;
    if (a[1] > point[1] !== b[1] > point[1] && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  });
  return inside;
}

export interface ProjectedHandle {
  readonly id: HandleId;
  readonly type: HandleShape['type'];
  readonly points: readonly Point2[];
}

const lineDistance = (point: Point2, points: readonly Point2[]): number =>
  points.slice(1).reduce((best, b, i) => Math.min(best, distanceToSegment(point, points[i] ?? b, b)), Infinity);

/** The handle under the pointer: the centre first, then the nearest line, then a plane square. @pure */
export function pickHandle(handles: readonly ProjectedHandle[], point: Point2): HandleId | null {
  const center = handles.find(
    (h) => h.type === 'disc' && Math.hypot(point[0] - (h.points[0]?.[0] ?? 0), point[1] - (h.points[0]?.[1] ?? 0)) <= CENTER_GRAB_PX,
  );
  if (center !== undefined) return center.id;
  let best: { id: HandleId; distance: number } | null = null;
  for (const handle of handles) {
    if (handle.type !== 'line') continue;
    const distance = lineDistance(point, handle.points);
    if (distance <= GRAB_PX && (best === null || distance < best.distance)) best = { id: handle.id, distance };
  }
  if (best !== null) return best.id;
  return handles.find((h) => h.type === 'area' && insidePolygon(point, h.points))?.id ?? null;
}

/** Signed angle (radians) from `from` to `to` about the unit `axis`, in (-π, π]. @pure */
export function signedAngle(from: Vec3, to: Vec3, axis: Vec3): number {
  return Math.atan2(dot3(axis, cross3(from, to)), dot3(from, to));
}

/** Accumulates a sweep: `total` plus the shortest step from where it stands to `raw`, so a drag can pass ±180°. @pure */
export function unwrapAngle(total: number, raw: number): number {
  const turn = 2 * Math.PI;
  const step = raw - total;
  return total + step - turn * Math.round(step / turn);
}

/** Shift steps: rotate 15°, scale 0.1; translate moves at a tenth of the pointer. */
export const ROTATE_STEP = Math.PI / 12;
export const FINE_TRANSLATE = 0.1;
const SCALE_STEP = 0.1;
const MIN_FACTOR = 0.01;

export const snapValue = (value: number, step: number): number => Math.round(value / step) * step;

/** Scale factor for `travel` pixels of pointer movement, `reference` pixels doubling the size. @pure */
export function scaleFactor(travel: number, reference: number, stepped: boolean): number {
  const factor = 1 + travel / reference;
  return Math.max(MIN_FACTOR, stepped ? snapValue(factor, SCALE_STEP) : factor);
}

/** Trim float noise: at most three decimals, no "-0". */
const tidy = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded === 0 ? 0 : rounded);
};

const signedText = (value: number): string => (tidy(value).startsWith('-') || tidy(value) === '0' ? tidy(value) : `+${tidy(value)}`);

export interface GizmoDelta {
  readonly translate: Vec3;
  /** Radians about the handle's axis. */
  readonly angle: number;
  readonly scale: Vec3;
}

export const NO_DELTA: GizmoDelta = { translate: [0, 0, 0], angle: 0, scale: [1, 1, 1] };

const NAMES = ['X', 'Y', 'Z'] as const;

/** The live value next to the dragged handle. @pure */
export function readoutText(handle: HandleId, delta: GizmoDelta, units: string): string {
  if (handle.kind === 'arc') return `${signedText((delta.angle * 180) / Math.PI)}°`;
  if (handle.kind === 'scale' || (handle.kind === 'center' && delta.scale.some((f) => f !== 1))) {
    const factor = delta.scale.reduce((best, f) => (Math.abs(f - 1) > Math.abs(best - 1) ? f : best), 1);
    return `×${tidy(factor)}`;
  }
  if (handle.kind === 'axis') return `${NAMES[handle.axis]} ${signedText(delta.translate[handle.axis])} ${units}`;
  const moved = ([0, 1, 2] as const).filter((i) => handle.kind === 'center' || i !== handle.axis);
  return `${moved.map((i) => `${NAMES[i]} ${signedText(delta.translate[i])}`).join('  ')} ${units}`;
}
