/**
 * Hinge reaction of a pivoting wing per physics step (13 FLT M4b, FLT-D50): the vehicle's accelerations come from backward differences of the
 * ground-frame velocity of the previous step (the first step has none: zero), the pivot rate and acceleration from the servo's step; exact per-step
 * peaks are kept in aux slots next to the surface's aero slots.
 */

import type { BodyKinematics } from '@core/dynamics/physicsEngine';
import type { Vec3 } from '@core/model/vectors';
import { len3, scale3, sub3, vec3At } from '@lib/vec3';
import type { AeroOutput } from './aeroSurface';
import { displacedWeightTorque, hingeReaction, type HingeRuntime } from './pivotMass';

/** Offsets of the hinge slots inside one surface's slot group (after the aero slots). */
export const HINGE = {
  force: 0,
  moment: 3,
  axial: 6,
  peakForce: 7,
  peakForceTime: 8,
  peakMoment: 9,
  peakMomentTime: 10,
  peakAxial: 11,
  peakAxialTime: 12,
  previousVelocity: 13,
  previousRate: 16,
  previousPivotRate: 19,
  hasPrevious: 20,
} as const;
export const HINGE_SLOTS = 21;

const read3 = (aux: Float64Array, at: number): Vec3 => vec3At(Array.from(aux.subarray(at, at + 3)), 0);
function write3(aux: Float64Array, at: number, v: Vec3): void {
  aux[at] = v[0];
  aux[at + 1] = v[1];
  aux[at + 2] = v[2];
}

function peak(aux: Float64Array, at: number, value: number, time: number): void {
  if (value > (aux[at] ?? 0)) {
    aux[at] = value;
    aux[at + 1] = time;
  }
}

/**
 * Hinge reaction of wing `h` for the step (`before` → `after` deg of the pivot) and the torque of its displaced weight about the vehicle's modelled
 * centre of mass (world, N·m), written to `aux` at `at` (the first hinge slot of the surface).
 */
export function stepHinge(
  h: HingeRuntime,
  aux: Float64Array,
  at: number,
  step: {
    readonly body: BodyKinematics;
    readonly output: AeroOutput;
    readonly beforeDeg: number;
    readonly afterDeg: number;
    readonly time: number;
    readonly dt: number;
    readonly gravity: Vec3;
  },
): Vec3 {
  const { body, output, dt } = step;
  const deg = 0.5 * (step.beforeDeg + step.afterDeg);
  const known = (aux[at + HINGE.hasPrevious] ?? 0) === 1;
  const velocity = body.linearVelocity;
  const rate = body.angularVelocity;
  const linearAcceleration = known ? scale3(sub3(velocity, read3(aux, at + HINGE.previousVelocity)), 1 / dt) : ([0, 0, 0] as Vec3);
  const angularAcceleration = known ? scale3(sub3(rate, read3(aux, at + HINGE.previousRate)), 1 / dt) : ([0, 0, 0] as Vec3);
  const pivotRate = ((step.afterDeg - step.beforeDeg) * Math.PI) / 180 / dt;
  const pivotAccel = known ? (pivotRate - (aux[at + HINGE.previousPivotRate] ?? 0)) / dt : 0;
  const reaction = hingeReaction(h, {
    orientation: body.orientation,
    angularVelocity: rate,
    angularAcceleration,
    linearAcceleration,
    deg,
    rateRadS: pivotRate,
    accelRadS2: pivotAccel,
    aeroForce: output.force,
    aeroMoment: output.moment,
    gravity: step.gravity,
  });
  write3(aux, at + HINGE.force, reaction.force);
  write3(aux, at + HINGE.moment, reaction.moment);
  aux[at + HINGE.axial] = reaction.axialNm;
  peak(aux, at + HINGE.peakForce, len3(reaction.force), step.time);
  peak(aux, at + HINGE.peakMoment, len3(reaction.moment), step.time);
  peak(aux, at + HINGE.peakAxial, Math.abs(reaction.axialNm), step.time);
  write3(aux, at + HINGE.previousVelocity, velocity);
  write3(aux, at + HINGE.previousRate, rate);
  aux[at + HINGE.previousPivotRate] = pivotRate;
  aux[at + HINGE.hasPrevious] = 1;
  return displacedWeightTorque(h, deg, body.orientation, step.gravity);
}
