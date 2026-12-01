/**
 * Tilt servo torque limit (FLT-D55, llull's DC-servo model): the hinge moment about the tilt axis from quantities the run already has, and the
 * quasi-static speed law that turns it into a reduced, stalled or back-driven servo rate. Pure functions.
 */

import type { BodyKinematics } from '@core/dynamics/physicsEngine';
import { cross3, dot3, scale3 } from '@lib/vec3';
import { rotate } from './frames';
import type { RotorOutput, RotorRuntime } from './rotorLaw';
import { tiltedAxis } from './rotorTilt';

/**
 * Moment the tilting rotor assembly puts on the body about +k (k the world tilt axis), N·m: the load the servo must oppose.
 * L = c · T − s · Q · (k · a) − k · (ω × H), with c = `thrustArmM`, T the thrust, Q the shaft torque, s = ±1 the spin, a the thrust axis at θ,
 * H = I_s 2πn s a the rotor momentum and ω the body rate. The servo's own θ̇ k drops out of k · (ω_total × H); the tilting parts are
 * massless (FLT-D51) and the rotor has no aero moment of its own about k, so there is no inertial or other term.
 */
export function hingeLoadNm(runtime: RotorRuntime, body: BodyKinematics, rpm: number, tiltDeg: number, output: RotorOutput): number {
  if (runtime.tiltAxis === null) return 0;
  const { rotor } = runtime;
  const k = rotate(body.orientation, runtime.tiltAxis);
  const a = rotate(body.orientation, tiltDeg === 0 ? runtime.axis : tiltedAxis(runtime.axis, runtime.tiltAxis, tiltDeg));
  const spin = rotor.spin === 'ccw' ? 1 : -1;
  const momentum = scale3(a, rotor.spinInertiaKgM2 * 2 * Math.PI * (rpm / 60) * spin);
  const armM = rotor.tilt?.thrustArmM;
  const arm = armM === undefined ? 0 : armM * output.thrust;
  return arm - spin * output.torque * dot3(k, a) - dot3(k, cross3(body.angularVelocity, momentum));
}

/** Servo speed of one step, deg/s, and whether the torque limit reduced it (stall, or back-driven). */
export interface LoadedRate {
  readonly rateDegS: number;
  readonly saturated: boolean;
}

/**
 * Servo speed under the hinge `loadNm` (about +k, `hingeLoadNm`), the servo being asked for `requestedDegS` (signed, from the lag / rate law; a speed above the no-load speed is capped to it, which is not saturation). The servo
 * must supply D = −load. DC motor torque available while driving at speed |ω| in the commanded direction d: τ_stall (1 − |ω| / ω_noload); braking: τ_stall.
 *  - D opposes the motion (D·d > 0): the commanded speed if |D| <= τ_stall (1 − |cmd| / ω_noload); else the speed where the available torque equals |D|,
 *    d · ω_noload (1 − |D| / τ_stall) (0 at |D| = τ_stall: stall); past stall the load back-drives it against the command.
 *  - D assists (D·d < 0), or the command is 0 (holding): the commanded speed (0 held) while |D| <= τ_stall.
 *  - |D| > τ_stall: back-driven in the load direction at ω_noload (|D| / τ_stall − 1), the speed where the shorted motor's back torque τ_stall (1 + |ω| / ω_noload)
 *    balances the load (never slower than the command in an assisting load).
 */
export function loadedRateDegS(stallNm: number, noLoadDegS: number, loadNm: number, requestedDegS: number): LoadedRate {
  const commandDegS = Math.sign(requestedDegS) * Math.min(Math.abs(requestedDegS), noLoadDegS);
  const demand = -loadNm;
  const size = Math.abs(demand);
  const direction = Math.sign(commandDegS);
  const backDriven = noLoadDegS * (size / stallNm - 1);
  if (direction === 0)
    return size <= stallNm ? { rateDegS: 0, saturated: false } : { rateDegS: -Math.sign(demand) * backDriven, saturated: true };
  if (demand * direction < 0)
    return size <= stallNm
      ? { rateDegS: commandDegS, saturated: false }
      : { rateDegS: direction * Math.max(Math.abs(commandDegS), backDriven), saturated: true };
  if (size <= stallNm * (1 - Math.abs(commandDegS) / noLoadDegS)) return { rateDegS: commandDegS, saturated: false };
  return size <= stallNm
    ? { rateDegS: direction * noLoadDegS * (1 - size / stallNm), saturated: true }
    : { rateDegS: -direction * backDriven, saturated: true };
}
