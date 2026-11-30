/**
 * Frame conversion between llull and ArduPilot (JSON SITL). The two conventions are stated once, here:
 * - llull world is Z-up; true north is +Y rotated `northAngleDeg` counter-clockwise seen from above (the document's `siteContext.northAngleDeg`,
 *   default 0 = +Y north, +X east); llull body axes are FLU (x forward, y left, z up) as modelled, so a vehicle modelled along +X at north angle 0
 *   faces east.
 * - ArduPilot world is NED (north, east, down); body axes are FRD (x forward, y right, z down).
 * A vector maps v -> (v . north, v . east, -v_z) and (body) (x, y, z) -> (x, -y, -z); an attitude q (FLU -> world) maps to q_W q q_B*,
 * with q_W the world map as a rotation and q_B the half-turn about x.
 */

import type { Quaternion, Vec3 } from '@core/model/vectors';
import { quaternionFromBasis } from '../frames';

export interface NedFrame {
  readonly worldToNed: (v: Vec3) => Vec3;
  readonly nedToWorld: (v: Vec3) => Vec3;
  readonly quaternionToNed: (q: Quaternion) => Quaternion;
}

/** llull body (FLU) <-> FRD (an involution). */
export const bodyToFrd = (v: Vec3): Vec3 => [v[0], -v[1], -v[2]];

const multiply = (a: Quaternion, b: Quaternion): Quaternion => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];

/** The world <-> NED map for a site whose true north is `northAngleDeg` counter-clockwise from +Y. */
export function nedFrame(northAngleDeg: number): NedFrame {
  const a = (northAngleDeg * Math.PI) / 180;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const north: Vec3 = [-sin, cos, 0];
  const east: Vec3 = [cos, sin, 0];
  // columns of the world -> NED matrix: images of the world axes x, y, z
  const worldRotation = quaternionFromBasis([north[0], east[0], 0], [north[1], east[1], 0], [0, 0, -1]);
  return {
    worldToNed: (v) => [v[0] * north[0] + v[1] * north[1], v[0] * east[0] + v[1] * east[1], -v[2]],
    nedToWorld: (v) => [v[0] * north[0] + v[1] * east[0], v[0] * north[1] + v[1] * east[1], -v[2]],
    quaternionToNed: (q) => multiply(multiply(worldRotation, q), [0, -1, 0, 0] as Quaternion),
  };
}

/** ZYX (yaw, pitch, roll) Euler angles of an FRD -> NED quaternion, radians: roll right wing down +, pitch nose up +, yaw clockwise from above (heading) +. */
export function eulerFromNedQuaternion(q: Quaternion): { readonly roll: number; readonly pitch: number; readonly yaw: number } {
  const [w, x, y, z] = q;
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
  return {
    roll: Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    pitch: Math.asin(sinPitch),
    yaw: Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
  };
}

/** Degrees counter-clockwise from world +X of the horizontal direction at compass `bearingDeg` (clockwise from true north), in [0, 360) for a site whose north is `northAngleDeg` counter-clockwise from +Y. */
export const worldAngleOfBearing = (northAngleDeg: number, bearingDeg: number): number =>
  (((90 + northAngleDeg - bearingDeg) % 360) + 360) % 360;
