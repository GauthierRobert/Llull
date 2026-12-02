/**
 * Lock-step ArduPilot JSON SITL session: one servo packet in, the body advanced by one ArduPilot frame (1 / frame rate, in physics substeps),
 * one JSON state out. Servo PWM -> rotor rpm (through a first-order motor lag, capped by the battery's sagging voltage) and, on a tilt channel,
 * -> the rotor's tilt angle (servo lag / rate limit) -> the flight rotor law (`rotorOutput`) and body drag in the air relative to the wind -> rigid-body state with ground contact (friction) -> IMU, position, velocity,
 * attitude in NED / FRD. Deterministic (seeded turbulence) and socket-free.
 */

import type { PhysicsEngine } from '@core/dynamics/physicsEngine';
import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3 } from '@lib/vec3';
import { rotateInverse } from '../frames';
import { bodyDragForce, rotorOutput } from '../rotorLaw';
import { airRelative, isCalm } from '../wind';
import { sessionWind } from './sitlWind';
import {
  CONTACT_TOLERANCE_M,
  DEFAULT_GROUND_FRICTION,
  DEFAULT_ROLLING_RESISTANCE,
  groundPlane,
  heightAbove,
  resolveContact,
  type GroundPlane,
  type GroundSlope,
} from './groundContact';
import {
  createEngineBody,
  engineContact,
  engineGround,
  planeHoldMoment,
  PLANE_REST_HEIGHT_M,
  PLANE_REST_SPEED_MPS,
  type EngineBody,
} from './sitlEngineBody';
import { type BodyState, kinematicsOf, stepBody, type Wrench } from './rigidBody';
import { encodeJsonState, parseServoPacket, type JsonState } from './ardupilotWire';
import { bodyToFrd, eulerFromNedQuaternion, nedFrame } from './sitlFrames';
import { createSitlPower } from './sitlPower';
import { createSitlTilts } from './sitlTilt';
import { rpmOfPwm, type SitlVehicle } from './sitlVehicle';

/** s: one realised turbulence segment (the longest the generator makes); later time starts a new seeded segment. */
const WIND_HORIZON_S = 600;

export interface SitlSessionOptions {
  /** Attitude reported to ArduPilot: Euler angles (roll, pitch, yaw) or the quaternion. */
  readonly attitude?: 'euler' | 'quaternion';
  /** World z (m) of the centre of mass when the vehicle rests on the ground; null = no ground (free fall). Default: the start height. */
  readonly groundAltitudeM?: number | null;
  /** Slope of the ground plane (through the start point); absent = flat. */
  readonly groundSlope?: GroundSlope;
  /** Coulomb friction coefficient of the ground. Default DEFAULT_GROUND_FRICTION. */
  readonly groundFriction?: number;
  /** Rolling-resistance coefficient: extra deceleration C_rr · support while the vehicle moves (never holds it). Default DEFAULT_ROLLING_RESISTANCE. */
  readonly rollingResistance?: number;
  /** s: first-order lag of the rotor speed behind the PWM command; 0 = instant. Default 0.02. */
  readonly motorTimeConstantS?: number;
  /** s: largest physics substep inside a frame. Default 0.001. */
  readonly maxSubstepS?: number;
  /**
   * Who integrates the body. `local_rk4` (default): the bridge's own RK4 with four wrench evaluations per step. `engine`: a free body in a
   * stepped session of `engine` (the wrench of the flight laws and the ground contact are held per physics step); a new frame length restarts the engine session at the current state.
   */
  readonly integrator?: 'local_rk4' | 'engine';
  /**
   * How the `engine` integrator touches the ground. `inputs` (default): per-step force and moment inputs (works on every engine; supports `rollingResistance`).
   * `plane`: the engine's own ground plane (`SimulationModel.ground`: MuJoCo only, the reference engine refuses it; no `rollingResistance`), a near-rigid
   * critically damped contact with Coulomb friction; its angular rate is still zeroed and the rotor moment cancelled while it rests on it (a tilted landing stays tilted). Ignored by `local_rk4`.
   */
  readonly engineGroundContact?: 'inputs' | 'plane';
  /** Physics engine of the `engine` integrator (`session` support required); ignored by `local_rk4`. */
  readonly engine?: PhysicsEngine;
}

export interface SitlSession {
  /** Reply for one servo packet, or why the packet is refused (nothing is stepped then). */
  handlePacket(packet: Uint8Array): { readonly reply: string; readonly frameCount: number } | { readonly error: string };
  /** Advance by `dtS` seconds with servo outputs `pwm` (µs, per rotor in order) and return the state at the new time (the PX4 bridge's lock-step). */
  advance(dtS: number, pwm: readonly number[]): JsonState;
  /** Tilt servo angle of every rotor now, deg (0 for a fixed rotor), in rotor order. */
  tiltDeg(): readonly number[];
  /** The state now, without stepping (the first sensor batch of a lock-step peer). */
  snapshot(): JsonState;
  /** Back to the start pose, time 0, full battery. */
  restart(): void;
  /** Free the engine session of the `engine` integrator (nothing to free for `local_rk4`); the session starts a new one if stepped again. */
  dispose(): void;
}

const initialState = (vehicle: SitlVehicle): BodyState => ({
  position: vehicle.start,
  velocity: vehicle.initialVelocity,
  orientation: [1, 0, 0, 0],
  bodyRate: rotateInverse([1, 0, 0, 0], vehicle.initialAngularVelocity),
});

export function createSitlSession(vehicle: SitlVehicle, options: SitlSessionOptions = {}): SitlSession {
  const makeSession = options.integrator === 'engine' ? options.engine?.session?.bind(options.engine) : undefined;
  if (options.integrator === 'engine' && makeSession === undefined)
    throw new Error("integrator 'engine' needs a physics engine with stepped sessions (options.engine)");
  const enginePlane = options.integrator === 'engine' && options.engineGroundContact === 'plane';
  if (enginePlane && (options.rollingResistance ?? DEFAULT_ROLLING_RESISTANCE) !== 0)
    throw new Error("engineGroundContact 'plane' has no rolling resistance (the engine's contact is Coulomb only): use 'inputs'");
  if (enginePlane && options.groundAltitudeM === null)
    throw new Error("engineGroundContact 'plane' needs a ground: groundAltitudeM is null (no ground)");
  const attitudeKind = options.attitude ?? 'euler';
  const ground = options.groundAltitudeM === undefined ? vehicle.start[2] : options.groundAltitudeM;
  const plane = ground === null ? null : groundPlane(vehicle.start, ground, options.groundSlope);
  const friction = options.groundFriction ?? DEFAULT_GROUND_FRICTION;
  const rolling = options.rollingResistance ?? DEFAULT_ROLLING_RESISTANCE;
  const tau = options.motorTimeConstantS ?? 0.02;
  const maxSubstep = options.maxSubstepS ?? 0.001;
  const ned = nedFrame(vehicle.northAngleDeg);
  const body = { massKg: vehicle.massKg, inertia: vehicle.inertia, gravity: vehicle.gravity };
  const windy = !isCalm(vehicle.wind);
  const wind = sessionWind(vehicle.wind, WIND_HORIZON_S);
  const power = createSitlPower(vehicle.power);
  const tilts = createSitlTilts(vehicle.rotors);
  let state = initialState(vehicle);
  let rpm: number[] = [];
  let time = 0;
  let lastCount = -1;
  let lastReply = '';
  let specific: Vec3 = scale3(vehicle.gravity, -1);
  let air: Vec3 = [0, 0, 0];
  let engineBody: { readonly body: EngineBody; readonly stepS: number } | null = null;
  /** Set once the engine session failed or was disposed: every later frame is refused with it (until `restart` clears a failure). */
  let engineRefusal: { readonly message: string; readonly final: boolean } | null = null;

  const torqueOf =
    (at: BodyState) =>
    (index: number, speed: number): number => {
      const rotor = vehicle.rotors[index];
      return rotor === undefined
        ? 0
        : rotorOutput(rotor, airRelative(kinematicsOf(at), air), speed, tilts.meanDeg(index), tilts.rateDegS(index)).torque;
    };
  const wrenchAt = (at: BodyState, speeds: readonly number[]): Wrench => {
    const kinematics = airRelative(kinematicsOf(at), air);
    let force: Vec3 = [0, 0, 0];
    let moment: Vec3 = [0, 0, 0];
    vehicle.rotors.forEach((rotor, i) => {
      const out = rotorOutput(rotor, kinematics, speeds[i] ?? 0, tilts.meanDeg(i), tilts.rateDegS(i));
      force = add3(force, out.force);
      moment = add3(moment, out.moment);
    });
    for (const drag of vehicle.drags) force = add3(force, bodyDragForce(drag, kinematics));
    return { force, moment };
  };

  /** One physics step of `h` s with the rotors at `speeds`; the ground plane stops the body and rubs its tangential velocity. */
  function substep(h: number, speeds: readonly number[]): void {
    const start = wrenchAt(state, speeds);
    const free = add3(scale3(start.force, 1 / vehicle.massKg), vehicle.gravity);
    const touching = plane !== null && heightAbove(plane, state.position) <= CONTACT_TOLERANCE_M;
    const held = touching && dot3(free, plane.normal) <= 0;
    const trial = stepBody(held ? { ...state, bodyRate: [0, 0, 0] } : state, body, vehicle.inverseInertia, (at) => wrenchAt(at, speeds), h);
    const next = held ? { ...trial, orientation: state.orientation, bodyRate: [0, 0, 0] as Vec3 } : trial;
    if (plane === null || heightAbove(plane, next.position) > CONTACT_TOLERANCE_M) {
      state = next;
      specific = scale3(wrenchAt(state, speeds).force, 1 / vehicle.massKg);
      return;
    }
    const supportAccel = Math.max(0, -dot3(free, plane.normal));
    const before = state;
    state = resolveContact(plane, before, next, supportAccel, friction, rolling, h);
    // the accelerometer reads the acceleration minus gravity: -g when held, the sliding deceleration when rubbing
    specific =
      supportAccel > 0
        ? add3(scale3(add3(state.velocity, scale3(before.velocity, -1)), 1 / h), scale3(vehicle.gravity, -1))
        : scale3(wrenchAt(state, speeds).force, 1 / vehicle.massKg);
  }

  /**
   * The engine body for steps of `h` s (created at the first step), or why it cannot be had. A new frame length (the engine's timestep is fixed per
   * session) restarts the session at the current state with the new timestep: position, velocity, attitude and rates carry over.
   */
  function engineFor(h: number): EngineBody | string {
    if (engineBody !== null && Math.abs(engineBody.stepS - h) <= 1e-12 * h) return engineBody.body;
    if (makeSession === undefined) return 'no physics engine';
    const from = engineBody === null ? undefined : state;
    try {
      releaseEngine();
      const made = createEngineBody(
        makeSession,
        vehicle,
        h,
        enginePlane && plane !== null ? engineGround(plane, friction, h) : undefined,
        from,
      );
      engineBody = { body: made, stepS: h };
      return made;
    } catch (error) {
      const message = `the physics engine refused the vehicle: ${error instanceof Error ? error.message : String(error)}`;
      // a restart for a new frame length lost the flying session: refuse until `restart` (never restart from the vehicle's start mid-flight)
      if (from !== undefined) engineRefusal = { message, final: false };
      return message;
    }
  }

  /** One physics step of `h` s in the engine session: flight wrench plus the ground contact, held for the step. */
  function engineSubstep(body: EngineBody, h: number, speeds: readonly number[]): void {
    const applied = wrenchAt(state, speeds);
    const before = state;
    if (enginePlane && plane !== null) {
      planeSubstep(body, h, speeds, applied, plane);
      return;
    }
    const contact = plane === null ? null : engineContact(vehicle, plane, state, applied, friction, rolling, h);
    body.step(h, contact === null ? applied : { force: add3(applied.force, contact.force), moment: add3(applied.moment, contact.moment) });
    state = body.state();
    // the accelerometer reads the acceleration minus gravity: what the support and the rotors gave, as in the local integrator
    specific =
      contact === null
        ? scale3(wrenchAt(state, speeds).force, 1 / vehicle.massKg)
        : add3(scale3(add3(state.velocity, scale3(before.velocity, -1)), 1 / h), scale3(vehicle.gravity, -1));
  }

  /** One step on the engine's plane: the engine holds the support and friction, the session holds the attitude (a moment) while the vehicle rests on it. */
  function planeSubstep(body: EngineBody, h: number, speeds: readonly number[], applied: Wrench, ground: GroundPlane): void {
    const before = state;
    const hold = planeHoldMoment(vehicle, ground, before, applied, h);
    body.step(h, hold === null ? applied : { force: applied.force, moment: add3(applied.moment, hold) });
    state = body.state();
    if (hold === null || heightAbove(ground, state.position) > PLANE_REST_HEIGHT_M) {
      specific = scale3(wrenchAt(state, speeds).force, 1 / vehicle.massKg);
      return;
    }
    // the accelerometer reads the measured acceleration minus gravity (dv / h - g): an impact shows in full
    const n = ground.normal;
    const measured = add3(scale3(add3(state.velocity, scale3(before.velocity, -1)), 1 / h), scale3(vehicle.gravity, -1));
    // at rest on the plane (normal speed under PLANE_REST_SPEED_MPS before and after the step) the vehicle does not accelerate along the normal: it reads -g there
    // (the engine's soft contact jitters its normal velocity by mm/s, which dv / h would read as tens of m/s2)
    const atRest = Math.abs(dot3(before.velocity, n)) < PLANE_REST_SPEED_MPS && Math.abs(dot3(state.velocity, n)) < PLANE_REST_SPEED_MPS;
    specific = atRest ? add3(measured, scale3(n, -dot3(measured, n) - dot3(vehicle.gravity, n))) : measured;
  }

  function advanceBy(dt: number, pwm: readonly number[]): string | null {
    const target = vehicle.rotors.map((_, i) => rpmOfPwm(pwm[i] ?? 0, vehicle.maxRpm[i] ?? 0));
    if (rpm.length === 0) rpm = target;
    const substeps = Math.max(1, Math.ceil(dt / maxSubstep - 1e-9));
    const h = dt / substeps;
    const blend = tau > 0 ? 1 - Math.exp(-h / tau) : 1;
    if (engineRefusal !== null) return engineRefusal.message;
    const engine = options.integrator === 'engine' ? engineFor(h) : null;
    if (typeof engine === 'string') return engine;
    tilts.command(pwm);
    try {
      stepSubsteps(engine, substeps, h, blend, target);
    } catch (error) {
      if (engine === null) throw error;
      // the engine session is lost mid-frame (rpm, tilts and the battery are half-advanced): the session refuses every later frame until `restart`
      engineRefusal = { message: `the physics engine failed: ${error instanceof Error ? error.message : String(error)}`, final: false };
      releaseEngine();
      return engineRefusal.message;
    }
    time += dt;
    return null;
  }

  function stepSubsteps(engine: EngineBody | null, substeps: number, h: number, blend: number, target: readonly number[]): void {
    for (let k = 0; k < substeps; k++) {
      tilts.step(h);
      air = windy ? wind(time + k * h) : air;
      rpm = rpm.map((value, i) => value + ((target[i] ?? 0) - value) * blend);
      const speeds = power.limit(rpm, torqueOf(state));
      power.step(speeds, torqueOf(state), time + k * h, h);
      if (engine === null) substep(h, speeds);
      else engineSubstep(engine, h, speeds);
    }
  }

  function stateOf(): JsonState {
    const q = ned.quaternionToNed(state.orientation);
    const euler = eulerFromNedQuaternion(q);
    const battery = power.reading();
    return {
      timestamp: time,
      gyro: bodyToFrd(state.bodyRate),
      accelBody: bodyToFrd(rotateInverse(state.orientation, specific)),
      position: ned.worldToNed(add3(state.position, scale3(vehicle.start, -1))),
      velocity: ned.worldToNed(state.velocity),
      ...(battery === null ? {} : { battery }),
      ...(windy ? { windNed: ned.worldToNed(air) } : {}),
      attitude:
        attitudeKind === 'euler' ? { kind: 'euler', value: [euler.roll, euler.pitch, euler.yaw] } : { kind: 'quaternion', value: q },
    };
  }

  /** Forgets the engine body before disposing it, so a dispose that throws never leaves a half-disposed body to dispose again. */
  function releaseEngine(): void {
    const old = engineBody;
    engineBody = null;
    old?.body.dispose();
  }

  /** Final for the `engine` integrator (a later frame is refused: the vehicle is not teleported to its start); nothing to do for `local_rk4`. */
  function dispose(): void {
    releaseEngine();
    if (options.integrator === 'engine') engineRefusal = { message: 'the engine session was disposed', final: true };
  }

  function restart(): void {
    releaseEngine();
    if (engineRefusal?.final !== true) engineRefusal = null;
    state = initialState(vehicle);
    rpm = [];
    tilts.reset();
    time = 0;
    power.reset();
    specific = scale3(vehicle.gravity, -1);
  }

  return {
    advance(dtS, pwm) {
      const refused = advanceBy(dtS, pwm);
      if (refused !== null) throw new Error(refused);
      return stateOf();
    },
    snapshot: stateOf,
    tiltDeg: tilts.angles,
    restart,
    dispose,
    handlePacket(packet) {
      const frame = parseServoPacket(packet);
      if ('error' in frame) return frame;
      if (frame.frameCount === lastCount) return { reply: lastReply, frameCount: frame.frameCount };
      if (frame.frameCount < lastCount) restart();
      const refused = advanceBy(1 / frame.frameRate, frame.pwm);
      if (refused !== null) return { error: refused };
      lastCount = frame.frameCount;
      lastReply = encodeJsonState(stateOf());
      return { reply: lastReply, frameCount: frame.frameCount };
    },
  };
}
