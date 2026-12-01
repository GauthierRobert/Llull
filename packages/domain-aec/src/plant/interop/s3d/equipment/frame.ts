/** The plant frame of the equipment package (plant 11 S3D, TECHNICAL_SPEC §5.3, §5.8): document points and directions in plant coordinates, metres. */

import type { Vec3 } from '@core/model/vectors';
import { powInt } from '@lib/powInt';
import type { S3dProfile } from '../model';

const RADIANS_PER_DEGREE = Math.PI / 180;
const DECIMALS_M = 6;
const DECIMALS_UNIT = 9;

/** A number as the sheets write it: rounded, never `-0`. */
export const roundTo = (value: number, decimals: number): number => {
  const scale = powInt(10, decimals);
  return Math.round(value * scale) / scale + 0;
};
export const metresCell = (value: number): number => roundTo(value, DECIMALS_M);
export const unitCell = (value: number): number => roundTo(value, DECIMALS_UNIT);

const rotationOf = (origin: S3dProfile['origin']): number => (origin.mode === 'none' ? 0 : origin.rotationDeg * RADIANS_PER_DEGREE);

/** Model point in metres -> plant point in metres: rotation about +Z then the offset; the identity when the profile origin mode is `none`. */
export function plantPoint(origin: S3dProfile['origin'], point: Vec3): Vec3 {
  if (origin.mode === 'none') return point;
  const angle = rotationOf(origin);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    point[0] * cos - point[1] * sin + origin.offsetM[0],
    point[0] * sin + point[1] * cos + origin.offsetM[1],
    point[2] + origin.offsetM[2],
  ];
}

/** Model direction -> plant direction (rotation only). */
export function plantDirection(origin: S3dProfile['origin'], direction: Vec3): Vec3 {
  if (origin.mode === 'none') return direction;
  const angle = rotationOf(origin);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [direction[0] * cos - direction[1] * sin, direction[0] * sin + direction[1] * cos, direction[2]];
}

/** Rotation of an equipment frame about +Z in plant degrees, in [0, 360). */
export function plantRotationDeg(origin: S3dProfile['origin'], angleRad: number): number {
  const degrees = angleRad / RADIANS_PER_DEGREE + (origin.mode === 'none' ? 0 : origin.rotationDeg);
  return roundTo(((degrees % 360) + 360) % 360, 6);
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
export const NORMAL_TOLERANCE = 1e-6;

/**
 * The secondary vector of a nozzle: the equipment frame's +Z projected perpendicular to `direction`, or the frame's +X when `direction` is parallel to Z.
 * @param frameX the equipment frame +X in plant coordinates
 */
export function secondaryVector(direction: Vec3, frameX: Vec3): Vec3 {
  for (const axis of [[0, 0, 1], frameX] as const) {
    const along = dot(axis, direction);
    const projected: Vec3 = [axis[0] - along * direction[0], axis[1] - along * direction[1], axis[2] - along * direction[2]];
    const size = length(projected);
    if (size > NORMAL_TOLERANCE) return [projected[0] / size, projected[1] / size, projected[2] / size];
  }
  return [0, 0, 0];
}

/** Why a nozzle's direction / secondary vector breaks S3D-EQP-06 (not a unit vector, not perpendicular), or null when both hold within 1e-6. */
export function directionProblem(direction: Vec3, secondary: Vec3): string | null {
  const unit = Math.abs(length(direction) - 1) <= NORMAL_TOLERANCE;
  const secondaryUnit = Math.abs(length(secondary) - 1) <= NORMAL_TOLERANCE;
  const perpendicular = Math.abs(dot(direction, secondary)) <= NORMAL_TOLERANCE;
  if (unit && secondaryUnit && perpendicular) return null;
  return `the direction is ${unit ? 'a unit vector' : 'not a unit vector'} and the secondary vector is ${secondaryUnit && perpendicular ? 'perpendicular' : 'not a perpendicular unit vector'}`;
}
