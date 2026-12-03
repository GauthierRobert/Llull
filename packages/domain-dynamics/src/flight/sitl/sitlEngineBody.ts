/**
 * The SITL vehicle as one free body of a physics-engine session (`integrator: 'engine'`): the engine integrates position, attitude and rates,
 * the flight laws and the ground are applied as a world force and moment held for each physics step (what `rigidBody.stepBody` does with four
 * evaluations of the wrench). The ground is either per-step inputs (`engineContact`: the default, works on every engine) or the engine's own plane
 * (`SimulationModel.ground`, `engineGround`): the engine resolves support and Coulomb friction, the session only holds the vehicle level on it.
 */

import type { PhysicsEngine, PhysicsSession, SimulationGround, SimulationModel } from '@core/dynamics/physicsEngine';
import type { Quaternion, Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3, sub3 } from '@lib/vec3';
import { multiplyQuaternion } from '@lib/quaternion';
import { rotate, rotateInverse } from '../frames';
import { heightAbove, type GroundPlane } from './groundContact';
import type { BodyState, Wrench } from './rigidBody';
import type { SitlVehicle } from './sitlVehicle';

/** Share of a penetration the contact removes per step (Baumgarte), capped at g h so a landing does not rebound: the rest of an impact overshoot leaves over the next few steps, without a bounce. */
const PENETRATION_RECOVERY = 0.2;

export interface EngineBody {
  /** Advance one physics step of `h` s (the session's timestep) under `wrench`. */
  step(h: number, wrench: Wrench): void;
  state(): BodyState;
  dispose(): void;
}

const NO_LOADS: SimulationModel['loads'] = () => ({ jointForces: {}, bodyForces: {}, bodyMoments: {} });

/** Inertia (body axes at the modelled pose) seen in world axes when the body is turned by `q`: R I Rᵀ, column by column. */
function worldInertia(inertia: SitlVehicle['inertia'], q: Quaternion): [Vec3, Vec3, Vec3] {
  const apply = (v: Vec3): Vec3 => rotate(q, [dot3(inertia[0], v), dot3(inertia[1], v), dot3(inertia[2], v)]);
  const [x, y, z] = [apply(rotateInverse(q, [1, 0, 0])), apply(rotateInverse(q, [0, 1, 0])), apply(rotateInverse(q, [0, 0, 1]))];
  return [
    [x[0], y[0], z[0]],
    [x[1], y[1], z[1]],
    [x[2], y[2], z[2]],
  ];
}

function modelOf(vehicle: SitlVehicle, ground: SimulationGround | undefined, from?: BodyState): SimulationModel {
  const i = from === undefined ? vehicle.inertia : worldInertia(vehicle.inertia, from.orientation);
  return {
    gravity: vehicle.gravity,
    bodies: [
      {
        id: vehicle.bodyId,
        parentId: null,
        mass: vehicle.massKg,
        centerOfMass: from === undefined ? vehicle.start : from.position,
        inertia: [i[0][0], i[1][1], i[2][2], i[0][1], i[0][2], i[1][2]],
        joint: null,
        fixed: false,
        initialTwist:
          from === undefined
            ? { linear: vehicle.initialVelocity, angular: vehicle.initialAngularVelocity }
            : { linear: from.velocity, angular: rotate(from.orientation, from.bodyRate) },
      },
    ],
    transmissions: [],
    loops: [],
    solver: { integrator: 'rk4', loopTimeConstant: 0.02, loopImpedance: 0.9 },
    servos: [],
    loads: NO_LOADS,
    bodyStates: [vehicle.bodyId],
    ...(ground === undefined ? {} : { ground }),
  };
}

/** Contact time constant of the engine plane, in physics steps: the stiffest the contact solver keeps stable is 2; 4 leaves a landing at 3 m/s a few mm of dynamic sag. */
const PLANE_TIME_CONSTANT_STEPS = 4;

/** The engine plane of `plane` for steps of `timestep` s with Coulomb coefficient `friction`. */
export const engineGround = (plane: GroundPlane, friction: number, timestep: number): SimulationGround => ({
  point: plane.point,
  normal: plane.normal,
  friction,
  timeConstantS: PLANE_TIME_CONSTANT_STEPS * timestep,
});

/**
 * The vehicle in a session made by `makeSession` (an engine's `session`) stepping at `timestep`; `ground` = the engine's plane (absent: the ground is per-step inputs).
 * `from`: start the session at that state instead of the vehicle's start (a session restarted mid-flight for a new frame length): the engine's
 * t = 0 pose is then the turned body, so its inertia is given in world axes (R I Rᵀ) and its reported rotation is composed with `from.orientation`.
 */
export function createEngineBody(
  makeSession: NonNullable<PhysicsEngine['session']>,
  vehicle: SitlVehicle,
  timestep: number,
  ground?: SimulationGround,
  from?: BodyState,
): EngineBody {
  const session: PhysicsSession = makeSession(modelOf(vehicle, ground, from), timestep);
  const id = vehicle.bodyId;
  const frame = from?.orientation;
  return {
    step(h, wrench) {
      session.advance(h, { bodyForces: { [id]: wrench.force }, bodyMoments: { [id]: wrench.moment } });
    },
    state() {
      const kinematics = session.state().bodies?.[id];
      if (kinematics === undefined) throw new Error(`the physics session reported no state for body '${id}'`);
      const orientation: Quaternion = frame === undefined ? kinematics.orientation : multiplyQuaternion(kinematics.orientation, frame);
      return {
        position: kinematics.position,
        velocity: kinematics.linearVelocity,
        orientation,
        bodyRate: rotateInverse(orientation, kinematics.angularVelocity),
      };
    },
    dispose: () => session.dispose(),
  };
}

/** World moment of inertia times `rate` (body axes) = R (I rate), world axes. */
const angularMomentum = (vehicle: SitlVehicle, orientation: Quaternion, rate: Vec3): Vec3 =>
  rotate(orientation, [dot3(vehicle.inertia[0], rate), dot3(vehicle.inertia[1], rate), dot3(vehicle.inertia[2], rate)]);

/**
 * The force and moment that make the ground act on the vehicle for the step of `h` s that starts at `state` under `applied`, or null when the
 * body will not reach the plane. The support force removes the normal velocity (and a penetration, `PENETRATION_RECOVERY` per step, at most g h of recovery speed) and never
 * pulls; Coulomb friction stops the tangential slide within one step when it can (stick) and else decelerates it by (μ + C_rr) · support;
 * a supported body also loses its angular rate and the rotor moment (its rate is zeroed and the rotor moment cancelled, as the local integrator does: a tilted landing stays tilted, it is not levelled).
 */
export function engineContact(
  vehicle: SitlVehicle,
  plane: GroundPlane,
  state: BodyState,
  applied: Wrench,
  friction: number,
  rolling: number,
  h: number,
): Wrench | null {
  const n = plane.normal;
  const free = add3(scale3(applied.force, 1 / vehicle.massKg), vehicle.gravity);
  const height = heightAbove(plane, state.position);
  const speed = dot3(state.velocity, n);
  const freeNormal = dot3(free, n);
  if (height + speed * h + 0.5 * freeNormal * h * h > 1e-9) return null;
  // the recovery speed never exceeds what the support gives back in one step against gravity (g h), so a landing does not rebound
  const target = Math.min(Math.max(0, (-PENETRATION_RECOVERY * height) / h), Math.max(0, -freeNormal) * h);
  const support = Math.max(0, (target - speed) / h - freeNormal);
  if (!(support > 0)) return null;
  const slide = sub3(state.velocity, scale3(n, speed));
  const pull = sub3(free, scale3(n, freeNormal));
  const stop = scale3(add3(scale3(slide, 1 / h), pull), -1);
  const stopSize = Math.hypot(stop[0], stop[1], stop[2]);
  const grip = friction * support;
  let tangential: Vec3 = [0, 0, 0];
  if (stopSize <= grip) tangential = stop;
  else if (stopSize > 0) {
    const moving = Math.hypot(slide[0], slide[1], slide[2]) > 0;
    tangential = scale3(stop, Math.min(stopSize, (friction + (moving ? rolling : 0)) * support) / stopSize);
  }
  const acceleration = add3(scale3(n, support), tangential);
  const spin = angularMomentum(vehicle, state.orientation, state.bodyRate);
  return { force: scale3(acceleration, vehicle.massKg), moment: sub3(scale3(spin, -1 / h), applied.moment) };
}

/** Height (m) of the centre of mass above the engine plane under which the vehicle counts as resting on it (the soft contact sags micrometres; a landing is dynamic above this). */
export const PLANE_REST_HEIGHT_M = 1e-4;

/** Speed (m/s) along the plane normal under which, before and after a step, the vehicle counts as at rest on the plane: above the hop's normal speed (about 0.02 m/s at 28 µm) and far below a landing. */
export const PLANE_REST_SPEED_MPS = 0.05;

/**
 * The moment that holds the vehicle level on the engine plane for the step of `h` s that starts at `state` under `applied`, or null when it is
 * not resting on it (above `PLANE_REST_HEIGHT_M`, or its net force leaves the plane: a take-off is free to tilt). The engine's point contact gives
 * the support and the friction; like the local integrator, a supported vehicle loses its angular rate and the rotor moment.
 */
export function planeHoldMoment(vehicle: SitlVehicle, plane: GroundPlane, state: BodyState, applied: Wrench, h: number): Vec3 | null {
  if (heightAbove(plane, state.position) > PLANE_REST_HEIGHT_M) return null;
  const free = add3(scale3(applied.force, 1 / vehicle.massKg), vehicle.gravity);
  if (dot3(free, plane.normal) > 0) return null;
  return sub3(scale3(angularMomentum(vehicle, state.orientation, state.bodyRate), -1 / h), applied.moment);
}
