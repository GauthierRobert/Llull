/**
 * Ground contact of the SITL vehicle: a plane (flat or sloped) the centre of mass cannot go below, with Coulomb friction and rolling resistance.
 * A resting vehicle is held by static friction as long as the net pull along the plane stays under (μ + C_rr) times the support force (exact for a
 * velocity-level step: the free step already carries the tangential force, friction removes at most its impulse and never reverses the slide).
 * The vehicle is a point of contact at its centre of mass (no tipping, no wheel geometry): a skid / wheel pair on a plane.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3, sub3 } from '@lib/vec3';
import type { BodyState } from './rigidBody';

/** Height (m) of the centre of mass above the plane under which the vehicle counts as touching it. */
export const CONTACT_TOLERANCE_M = 1e-9;

/** Default Coulomb coefficient: rubber or plastic skids on dry concrete or asphalt (Engineering Toolbox, 0.5 to 0.8). */
export const DEFAULT_GROUND_FRICTION = 0.6;

/** Default rolling-resistance coefficient: small pneumatic wheels on hard ground (0.01 to 0.03). */
export const DEFAULT_ROLLING_RESISTANCE = 0.02;

export interface GroundPlane {
  /** A point of the plane, world m. */
  readonly point: Vec3;
  /** Unit normal, pointing up (away from the ground). */
  readonly normal: Vec3;
}

/** Slope of the ground: `angleDeg` from the horizontal, descending towards the world horizontal direction `downhillDeg` (counter-clockwise from +X). */
export interface GroundSlope {
  readonly angleDeg: number;
  readonly downhillDeg: number;
}

/** The plane through `anchor` (its z replaced by `altitudeM`), flat or sloped. */
export function groundPlane(anchor: Vec3, altitudeM: number, slope: GroundSlope | undefined): GroundPlane {
  const point: Vec3 = [anchor[0], anchor[1], altitudeM];
  if (slope === undefined) return { point, normal: [0, 0, 1] };
  const theta = (slope.angleDeg * Math.PI) / 180;
  const phi = (slope.downhillDeg * Math.PI) / 180;
  return { point, normal: [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)] };
}

/** Signed height of `position` above the plane, m. */
export const heightAbove = (plane: GroundPlane, position: Vec3): number => dot3(plane.normal, sub3(position, plane.point));

/**
 * The state after a step of `h` seconds that went through (or onto) the plane: the position is put back on it, the velocity into it is removed
 * and the tangential velocity loses the friction impulse of the support force (`supportAccel`, m/s² along the normal) over the step plus that of
 * the impact (the speed into the plane at the start of the step). `frictionCoefficient` is μ + C_rr. A body that was on the plane and ends the step
 * with no slide is held where it was (static friction: no creep from the tangential step the free motion took).
 */
export function resolveContact(
  plane: GroundPlane,
  before: BodyState,
  after: BodyState,
  supportAccel: number,
  frictionCoefficient: number,
  h: number,
): BodyState {
  const n = plane.normal;
  const normalSpeed = dot3(after.velocity, n);
  const tangential = sub3(after.velocity, scale3(n, normalSpeed));
  const budget = frictionCoefficient * (supportAccel * h + Math.max(0, -dot3(before.velocity, n)));
  const speed = Math.hypot(tangential[0], tangential[1], tangential[2]);
  const stuck = speed <= budget;
  const slide = stuck ? ([0, 0, 0] as Vec3) : scale3(tangential, 1 - budget / speed);
  const held = stuck && heightAbove(plane, before.position) <= CONTACT_TOLERANCE_M;
  const anchor = held ? before.position : after.position;
  return {
    ...after,
    position: sub3(anchor, scale3(n, heightAbove(plane, anchor))),
    velocity: add3(slide, scale3(n, Math.max(0, normalSpeed))),
    bodyRate: [0, 0, 0],
  };
}
