/** Ship frame table maths (TR-SVC-13): frame number <-> longitudinal position, and ship coordinates <-> world. Pure, mm. */

import type { Vec3 } from '@core/model/vectors';
import type { ShipFrames, ShipSpacing } from './model';

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Longitudinal position (mm from the aft perpendicular) of frame `frameNumber`; frames aft of 0 use the first spacing. */
export function framePosition(spacing: readonly ShipSpacing[], frameNumber: number): number {
  const first = spacing[0];
  if (first === undefined) return Number.NaN;
  if (frameNumber <= 0) return first.spacingMm * frameNumber;
  let position = 0;
  spacing.forEach((row, index) => {
    const next = spacing[index + 1];
    const span = Math.min(frameNumber, next === undefined ? Infinity : next.fromFrame) - row.fromFrame;
    if (span > 0) position += row.spacingMm * span;
  });
  return position;
}

/** Frame number (fractional) at longitudinal position `x` mm: the inverse of `framePosition`. */
export function frameNumberAt(spacing: readonly ShipSpacing[], x: number): number {
  const first = spacing[0];
  if (first === undefined) return Number.NaN;
  if (x <= 0) return x / first.spacingMm;
  let start = 0;
  for (const [index, row] of spacing.entries()) {
    const next = spacing[index + 1];
    const end = next === undefined ? Infinity : start + row.spacingMm * (next.fromFrame - row.fromFrame);
    if (x <= end) return row.fromFrame + (x - start) / row.spacingMm;
    start = end;
  }
  return Number.NaN;
}

export const frameLabel = (prefix: string, frameNumber: number): string => `${prefix}${frameNumber}`;

/** Frame number of a label such as "Fr50" (or of a plain number string); null when it is not a label of this table. */
export function frameNumberOfLabel(prefix: string, label: string): number | null {
  const text = label.startsWith(prefix) ? label.slice(prefix.length) : label;
  const value = text.trim() === '' ? Number.NaN : Number(text);
  return Number.isFinite(value) ? value : null;
}

const sign = (flag: boolean): 1 | -1 => (flag ? 1 : -1);

/** Ship coordinates [x, y, z] (mm; x from the aft perpendicular) -> world. */
export function shipToWorld(ship: ShipFrames, point: Vec3): Vec3 {
  const theta = radians(ship.rotationDegCcw);
  const [cos, sin] = [Math.cos(theta), Math.sin(theta)];
  const [x, y, z] = [
    sign(ship.axes.x === 'forward') * point[0],
    sign(ship.axes.y === 'port') * point[1],
    sign(ship.axes.z === 'up') * point[2],
  ];
  return [ship.origin[0] + cos * x - sin * y, ship.origin[1] + sin * x + cos * y, ship.origin[2] + z];
}

/** World -> ship coordinates [x, y, z]. */
export function shipFromWorld(ship: ShipFrames, point: Vec3): Vec3 {
  const theta = radians(ship.rotationDegCcw);
  const [cos, sin] = [Math.cos(theta), Math.sin(theta)];
  const [dx, dy, dz] = [point[0] - ship.origin[0], point[1] - ship.origin[1], point[2] - ship.origin[2]];
  return [
    sign(ship.axes.x === 'forward') * (cos * dx + sin * dy),
    sign(ship.axes.y === 'port') * (-sin * dx + cos * dy),
    sign(ship.axes.z === 'up') * dz,
  ];
}

/** The frame nearest to ship position `x`, and the signed distance of `x` from it (mm, positive toward the bow). */
export function nearestFrame(ship: ShipFrames, x: number): { readonly number: number; readonly label: string; readonly offsetMm: number } {
  const number = Math.round(frameNumberAt(ship.spacing, x));
  return { number, label: frameLabel(ship.prefix, number), offsetMm: x - framePosition(ship.spacing, number) };
}
