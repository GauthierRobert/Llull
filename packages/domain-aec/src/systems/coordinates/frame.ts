/** Frame conversion of a local coordinate system (TR-S3P-09): `local = R(-theta) (p - origin)` about +Z, `world = origin + R(theta) local`. Pure, mm. */

import type { Vec3 } from '@core/model/vectors';
import type { CoordinateSystem } from './model';

type Frame = Pick<CoordinateSystem, 'origin' | 'rotationDegCcw'>;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** World point -> coordinates in `frame`. */
export function toLocal(frame: Frame, point: Vec3): Vec3 {
  const theta = radians(frame.rotationDegCcw);
  const [cos, sin] = [Math.cos(theta), Math.sin(theta)];
  const [dx, dy, dz] = [point[0] - frame.origin[0], point[1] - frame.origin[1], point[2] - frame.origin[2]];
  return [cos * dx + sin * dy, -sin * dx + cos * dy, dz];
}

/** Coordinates in `frame` -> world point. */
export function toWorld(frame: Frame, point: Vec3): Vec3 {
  const theta = radians(frame.rotationDegCcw);
  const [cos, sin] = [Math.cos(theta), Math.sin(theta)];
  return [frame.origin[0] + cos * point[0] - sin * point[1], frame.origin[1] + sin * point[0] + cos * point[1], frame.origin[2] + point[2]];
}

/** `{ E: x, N: y, EL: z }` of a local point under the axis names of `frame`. */
export function labelled(frame: Pick<CoordinateSystem, 'axisNames'>, local: Vec3): Record<string, number> {
  return { [frame.axisNames[0]]: local[0], [frame.axisNames[1]]: local[1], [frame.axisNames[2]]: local[2] };
}
