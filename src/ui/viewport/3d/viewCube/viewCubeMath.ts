// Pure maths of the view cube: which faces exist (Z-up world), the direction a face / edge / corner looks from, the CSS matrices that
// draw the cube as the camera sees the model, and the path of the animated turn.

import type { Vec3 } from '@core/model/types';
import { add3, normalize3, scale3 } from '@lib/vec3';

export interface CubeFace {
  readonly name: 'Front' | 'Back' | 'Right' | 'Left' | 'Top' | 'Bottom';
  /** Outward normal. */
  readonly n: Vec3;
  /** Text direction on the face. */
  readonly u: Vec3;
  /** Downward on the face. */
  readonly v: Vec3;
}

export const CUBE_FACES: readonly CubeFace[] = [
  { name: 'Front', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { name: 'Back', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, -1] },
  { name: 'Right', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, -1] },
  { name: 'Left', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, -1] },
  { name: 'Top', n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] },
  { name: 'Bottom', n: [0, 0, -1], u: [1, 0, 0], v: [0, 1, 0] },
];

export type Zone = -1 | 0 | 1;

/** The direction (from the target to the eye) of a zone of a face: its middle, an edge (one of `su`/`sv`) or a corner (both). */
export function zoneDirection(face: CubeFace, su: Zone, sv: Zone): Vec3 {
  return normalize3(add3(face.n, add3(scale3(face.u, su), scale3(face.v, sv))));
}

/** CSS `matrix3d` of a face of a cube of half side `half` px, in world axes. */
export function faceMatrix({ u, v, n }: CubeFace, half: number): string {
  return `matrix3d(${[...u, 0, ...v, 0, ...n, 0, ...scale3(n, half), 1].join(',')})`;
}

/**
 * CSS `matrix3d` of the whole cube: world → screen for a camera whose world matrix has these columns (right, up, back). CSS y points
 * down, hence the sign of `up`.
 */
export function cubeMatrix(right: Vec3, up: Vec3, back: Vec3): string {
  const column = (i: 0 | 1 | 2): number[] => [right[i], -up[i], back[i], 0].map((x) => Math.round(x * 1e6) / 1e6 + 0);
  return `matrix3d(${[...column(0), ...column(1), ...column(2), 0, 0, 0, 1].join(',')})`;
}

export interface Orbit {
  readonly azimuth: number;
  readonly polar: number;
}

/** Polar angle kept off the poles, where the up vector would be parallel to the view. */
const POLE = 1e-3;

/** Spherical angles (Z-up; azimuth from +Y toward +X) of an eye direction. Straight up or down keeps +Y at the top of the screen. */
export function orbitOf(direction: Vec3): Orbit {
  const [x, y, z] = normalize3(direction);
  const flat = Math.hypot(x, y);
  if (flat < 1e-6) return { azimuth: Math.PI, polar: z > 0 ? POLE : Math.PI - POLE };
  return { azimuth: Math.atan2(x, y), polar: Math.acos(Math.max(-1, Math.min(1, z))) };
}

/** `t` in [0, 1] of the turn from `from` to `to`, eased, taking the short way round. */
export function turnAt(from: Orbit, to: Orbit, t: number): Orbit {
  const eased = t * t * (3 - 2 * t);
  const turn = 2 * Math.PI;
  const delta = to.azimuth - from.azimuth;
  const short = delta - turn * Math.round(delta / turn);
  return { azimuth: from.azimuth + short * eased, polar: from.polar + (to.polar - from.polar) * eased };
}
