/**
 * Frame conversion between llull and ArduPilot (JSON SITL). The two conventions are stated once, here:
 * - llull world is Z-up with +X = North, +Y = West, +Z = Up (a vehicle at its modelled pose faces +X = North); llull body axes are
 *   FLU (x forward, y left, z up) as modelled.
 * - ArduPilot world is NED (north, east, down); body axes are FRD (x forward, y right, z down).
 * Both conversions are the proper rotation C = diag(1, -1, -1) (a half-turn about x), so a quaternion q (body -> world) maps to
 * C q C* = (w, x, -y, -z) and a vector v to (x, -y, -z).
 */

import type { Quaternion, Vec3 } from '@core/model/vectors';

/** llull world (X north, Y west, Z up) <-> NED (the same map in both directions: an involution). */
export const worldToNed = (v: Vec3): Vec3 => [v[0], -v[1], -v[2]];

/** llull body (FLU) <-> FRD (an involution as well). */
export const bodyToFrd = (v: Vec3): Vec3 => [v[0], -v[1], -v[2]];

/** Attitude body-FLU -> world (llull) as the attitude FRD -> NED. */
export const quaternionToNed = (q: Quaternion): Quaternion => [q[0], q[1], -q[2], -q[3]];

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
