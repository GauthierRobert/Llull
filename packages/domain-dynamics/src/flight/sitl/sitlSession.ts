/**
 * Lock-step ArduPilot JSON SITL session: one servo packet in, the body advanced by one ArduPilot frame (1 / frame rate, in physics substeps),
 * one JSON state out. Servo PWM -> rotor rpm (through a first-order motor lag) -> the flight rotor law (`rotorOutput`) and body drag ->
 * rigid-body state -> IMU, position, velocity, attitude in NED / FRD. Deterministic and socket-free.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, scale3 } from '@lib/vec3';
import { rotateInverse } from '../frames';
import { bodyDragForce, rotorOutput } from '../rotorLaw';
import { type BodyState, kinematicsOf, stepBody, type Wrench } from './rigidBody';
import { encodeJsonState, parseServoPacket, type JsonState, type ServoFrame } from './ardupilotWire';
import { bodyToFrd, eulerFromNedQuaternion, quaternionToNed, worldToNed } from './sitlFrames';
import { rpmOfPwm, type SitlVehicle } from './sitlVehicle';

export interface SitlSessionOptions {
  /** Attitude reported to ArduPilot: Euler angles (roll, pitch, yaw) or the quaternion. */
  readonly attitude?: 'euler' | 'quaternion';
  /** World z (m) of the centre of mass when the vehicle rests on the ground; null = no ground (free fall). Default: the start height. */
  readonly groundAltitudeM?: number | null;
  /** s: first-order lag of the rotor speed behind the PWM command; 0 = instant. Default 0.02. */
  readonly motorTimeConstantS?: number;
  /** s: largest physics substep inside a frame. Default 0.001. */
  readonly maxSubstepS?: number;
}

export interface SitlSession {
  /** Reply for one servo packet, or why the packet is refused (nothing is stepped then). */
  handlePacket(packet: Uint8Array): { readonly reply: string; readonly frameCount: number } | { readonly error: string };
  state(): BodyState;
  /** rev/min per rotor, servo output order. */
  rpm(): readonly number[];
}

const initialState = (vehicle: SitlVehicle): BodyState => ({
  position: vehicle.start,
  velocity: vehicle.initialVelocity,
  orientation: [1, 0, 0, 0],
  bodyRate: rotateInverse([1, 0, 0, 0], vehicle.initialAngularVelocity),
});

export function createSitlSession(vehicle: SitlVehicle, options: SitlSessionOptions = {}): SitlSession {
  const attitudeKind = options.attitude ?? 'euler';
  const ground = options.groundAltitudeM === undefined ? vehicle.start[2] : options.groundAltitudeM;
  const tau = options.motorTimeConstantS ?? 0.02;
  const maxSubstep = options.maxSubstepS ?? 0.001;
  const body = { massKg: vehicle.massKg, inertia: vehicle.inertia, gravity: vehicle.gravity };
  let state = initialState(vehicle);
  let rpm: number[] = [];
  let time = 0;
  let lastCount = -1;
  let lastReply = '';
  let specific: Vec3 = scale3(vehicle.gravity, -1);

  const wrenchAt = (at: BodyState): Wrench => {
    const kinematics = kinematicsOf(at);
    let force: Vec3 = [0, 0, 0];
    let moment: Vec3 = [0, 0, 0];
    vehicle.rotors.forEach((rotor, i) => {
      const out = rotorOutput(rotor, kinematics, rpm[i] ?? 0);
      force = add3(force, out.force);
      moment = add3(moment, out.moment);
    });
    for (const drag of vehicle.drags) force = add3(force, bodyDragForce(drag, kinematics));
    return { force, moment };
  };
  const lifting = (wrench: Wrench): boolean => wrench.force[2] / vehicle.massKg + vehicle.gravity[2] > 0;

  function substep(h: number, grounded: boolean): boolean {
    const start = wrenchAt(state);
    if (grounded && !lifting(start)) {
      state = { ...state, velocity: [0, 0, 0], bodyRate: [0, 0, 0] };
      specific = scale3(vehicle.gravity, -1);
      return true;
    }
    state = stepBody(state, body, vehicle.inverseInertia, wrenchAt, h);
    const wrench = wrenchAt(state);
    specific = scale3(wrench.force, 1 / vehicle.massKg);
    if (ground !== null && state.position[2] <= ground) {
      state = { ...state, position: [state.position[0], state.position[1], ground], velocity: [0, 0, 0], bodyRate: [0, 0, 0] };
      if (!lifting(wrench)) specific = scale3(vehicle.gravity, -1);
      return !lifting(wrench);
    }
    return false;
  }

  function advanceFrame(frame: ServoFrame): void {
    const dt = 1 / frame.frameRate;
    const target = vehicle.rotors.map((_, i) => rpmOfPwm(frame.pwm[i] ?? 0, vehicle.maxRpm[i] ?? 0));
    if (rpm.length === 0) rpm = target;
    const substeps = Math.max(1, Math.ceil(dt / maxSubstep - 1e-9));
    const h = dt / substeps;
    const blend = tau > 0 ? 1 - Math.exp(-h / tau) : 1;
    let grounded = ground !== null && state.position[2] <= ground;
    for (let k = 0; k < substeps; k++) {
      rpm = rpm.map((value, i) => value + ((target[i] ?? 0) - value) * blend);
      grounded = substep(h, grounded);
    }
    time += dt;
  }

  function stateOf(): JsonState {
    const q = quaternionToNed(state.orientation);
    const euler = eulerFromNedQuaternion(q);
    return {
      timestamp: time,
      gyro: bodyToFrd(state.bodyRate),
      accelBody: bodyToFrd(rotateInverse(state.orientation, specific)),
      position: worldToNed(add3(state.position, scale3(vehicle.start, -1))),
      velocity: worldToNed(state.velocity),
      attitude:
        attitudeKind === 'euler' ? { kind: 'euler', value: [euler.roll, euler.pitch, euler.yaw] } : { kind: 'quaternion', value: q },
    };
  }

  return {
    handlePacket(packet) {
      const frame = parseServoPacket(packet);
      if ('error' in frame) return frame;
      if (frame.frameCount === lastCount) return { reply: lastReply, frameCount: frame.frameCount };
      if (frame.frameCount < lastCount) {
        state = initialState(vehicle);
        rpm = [];
        time = 0;
        specific = scale3(vehicle.gravity, -1);
      }
      advanceFrame(frame);
      lastCount = frame.frameCount;
      lastReply = encodeJsonState(stateOf());
      return { reply: lastReply, frameCount: frame.frameCount };
    },
    state: () => state,
    rpm: () => rpm,
  };
}
