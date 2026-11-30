/**
 * Free rigid body integrator for the SITL bridge: RK4 over position, velocity, attitude and body angular rate under world forces and moments
 * about the centre of mass. The engine port (`PhysicsEngine.simulate`) runs a whole trace and cannot be stepped frame by frame, so the
 * lock-step bridge integrates with this small stepper and the same flight laws (`rotorOutput`, `bodyDragForce`).
 */

import type { BodyKinematics } from '@core/dynamics/physicsEngine';
import type { Quaternion, Vec3 } from '@core/model/vectors';
import { invertDense } from '@lib/denseLinalg';
import { add3, cross3, scale3, sub3 } from '@lib/vec3';
import type { Inertia3 } from '../controller';
import { rotate, rotateInverse } from '../frames';

/** State of the body: world position and velocity of the centre of mass, attitude body -> world, angular velocity in body axes. */
export interface BodyState {
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly orientation: Quaternion;
  readonly bodyRate: Vec3;
}

/** World force (N, without gravity) and world moment about the centre of mass (N·m) at a state. */
export interface Wrench {
  readonly force: Vec3;
  readonly moment: Vec3;
}

export interface RigidBodyProperties {
  readonly massKg: number;
  readonly inertia: Inertia3;
  /** m/s², world (the acceleration of free fall). */
  readonly gravity: Vec3;
}

export const kinematicsOf = (state: BodyState): BodyKinematics => ({
  position: state.position,
  orientation: state.orientation,
  linearVelocity: state.velocity,
  angularVelocity: rotate(state.orientation, state.bodyRate),
});

const mul = (m: Inertia3, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

const quaternionRate = (q: Quaternion, w: Vec3): Quaternion => [
  0.5 * (-q[1] * w[0] - q[2] * w[1] - q[3] * w[2]),
  0.5 * (q[0] * w[0] + q[2] * w[2] - q[3] * w[1]),
  0.5 * (q[0] * w[1] - q[1] * w[2] + q[3] * w[0]),
  0.5 * (q[0] * w[2] + q[1] * w[1] - q[2] * w[0]),
];

/** Inverse of the inertia tensor, or null when it is singular. */
export function inverseInertia(inertia: Inertia3): Inertia3 | null {
  const inverse = invertDense(inertia.map((row) => [...row]));
  const [a, b, c] = inverse ?? [];
  return a === undefined || b === undefined || c === undefined
    ? null
    : [
        [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0],
        [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0],
        [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0],
      ];
}

interface Derivative {
  readonly velocity: Vec3;
  readonly acceleration: Vec3;
  readonly orientationRate: Quaternion;
  readonly bodyAcceleration: Vec3;
}

function derivative(state: BodyState, wrench: Wrench, body: RigidBodyProperties, inverse: Inertia3): Derivative {
  const moment = rotateInverse(state.orientation, wrench.moment);
  const gyro = cross3(state.bodyRate, mul(body.inertia, state.bodyRate));
  return {
    velocity: state.velocity,
    acceleration: add3(scale3(wrench.force, 1 / body.massKg), body.gravity),
    orientationRate: quaternionRate(state.orientation, state.bodyRate),
    bodyAcceleration: mul(inverse, sub3(moment, gyro)),
  };
}

function advance(state: BodyState, d: Derivative, h: number): BodyState {
  const q = state.orientation;
  const next: Quaternion = [
    q[0] + h * d.orientationRate[0],
    q[1] + h * d.orientationRate[1],
    q[2] + h * d.orientationRate[2],
    q[3] + h * d.orientationRate[3],
  ];
  return {
    position: add3(state.position, scale3(d.velocity, h)),
    velocity: add3(state.velocity, scale3(d.acceleration, h)),
    orientation: next,
    bodyRate: add3(state.bodyRate, scale3(d.bodyAcceleration, h)),
  };
}

const normalised = (q: Quaternion): Quaternion => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};

/**
 * One RK4 step of `h` seconds. `wrenchAt` is evaluated at the four stages (the rotor speeds are constant over the step; the force and moment
 * depend on the state through inflow, drag and the gyroscopic term).
 */
export function stepBody(
  state: BodyState,
  body: RigidBodyProperties,
  inverse: Inertia3,
  wrenchAt: (state: BodyState) => Wrench,
  h: number,
): BodyState {
  const k1 = derivative(state, wrenchAt(state), body, inverse);
  const s2 = advance(state, k1, h / 2);
  const k2 = derivative(s2, wrenchAt(s2), body, inverse);
  const s3 = advance(state, k2, h / 2);
  const k3 = derivative(s3, wrenchAt(s3), body, inverse);
  const s4 = advance(state, k3, h);
  const k4 = derivative(s4, wrenchAt(s4), body, inverse);
  const mean = <T extends Vec3 | Quaternion>(a: T, b: T, c: T, d: T): number[] =>
    a.map((_, i) => ((a[i] ?? 0) + 2 * (b[i] ?? 0) + 2 * (c[i] ?? 0) + (d[i] ?? 0)) / 6);
  const [vx = 0, vy = 0, vz = 0] = mean(k1.velocity, k2.velocity, k3.velocity, k4.velocity);
  const [ax = 0, ay = 0, az = 0] = mean(k1.acceleration, k2.acceleration, k3.acceleration, k4.acceleration);
  const [qw = 0, qx = 0, qy = 0, qz = 0] = mean(k1.orientationRate, k2.orientationRate, k3.orientationRate, k4.orientationRate);
  const [bx = 0, by = 0, bz = 0] = mean(k1.bodyAcceleration, k2.bodyAcceleration, k3.bodyAcceleration, k4.bodyAcceleration);
  const next = advance(
    state,
    { velocity: [vx, vy, vz], acceleration: [ax, ay, az], orientationRate: [qw, qx, qy, qz], bodyAcceleration: [bx, by, bz] },
    h,
  );
  return { ...next, orientation: normalised(next.orientation) };
}
