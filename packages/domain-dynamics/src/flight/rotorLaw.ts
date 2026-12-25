/**
 * Body-frame rotor law (TR-FLT-02) and body drag (TR-FLT-03), pure functions of the body state: the engine calls them every step through the
 * `loads` callback, the report re-evaluates them on the recorded samples.
 */

import { elementAt } from '@lib/elementAt';
import type { BodyKinematics } from '@core/dynamics/physicsEngine';
import type { Vec3 } from '@core/model/vectors';
import { pchipEvaluate, pchipSlopes } from '@lib/pchip';
import { add3, cross3, dot3, normalize3OrZero, scale3, sub3 } from '@lib/vec3';
import type { BodyDrag, Rotor } from './model';
import { rotate, rotateInverse } from './frames';
import { pow } from '@lib/pow';
import { tiltedAxis, unitTiltAxis } from './rotorTilt';

/** |J| above which a static (J = 0) coefficient pair is outside its validated range (FLT_OUTSIDE_VALIDATED_RANGE). */
export const STATIC_ADVANCE_RATIO_LIMIT = 0.05;

interface Curve {
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  readonly slopes: readonly number[];
}

const curveOf = (xs: readonly number[], ys: readonly number[]): Curve => ({ xs, ys, slopes: pchipSlopes(xs, ys) });

/** A rotor compiled for one run: body-fixed vectors in metres from the body's centre of mass, PCHIP slopes computed once. */
export interface RotorRuntime {
  readonly rotor: Rotor;
  /** Hub minus centre of mass at the modelled pose, m (fixed in the body). */
  readonly arm: Vec3;
  /** Unit thrust axis, fixed in the body. */
  readonly axis: Vec3;
  /** Unit tilt axis, fixed in the body; null = a fixed rotor (the servo is `rotor.tilt`). */
  readonly tiltAxis: Vec3 | null;
  readonly law:
    | { readonly kind: 'static'; readonly thrustCoefficient: number; readonly powerCoefficient: number }
    | {
        readonly kind: 'table';
        readonly thrust: Curve;
        readonly power: Curve;
        /** The end slopes go on beyond the table instead of the held end values (`withEndSlopes`: linearisation only). */
        readonly endSlopes?: true;
      };
}

export function compileRotor(rotor: Rotor, centerOfMass: Vec3, metresPerUnit: number): RotorRuntime {
  const { coefficients } = rotor;
  const js = coefficients.kind === 'table' ? coefficients.points.map((point) => point[0]) : [];
  const law: RotorRuntime['law'] =
    coefficients.kind === 'table'
      ? {
          kind: 'table',
          thrust: curveOf(
            js,
            coefficients.points.map((point) => point[1]),
          ),
          power: curveOf(
            js,
            coefficients.points.map((point) => point[2]),
          ),
        }
      : { kind: 'static', thrustCoefficient: coefficients.thrustCoefficient, powerCoefficient: coefficients.powerCoefficient };
  return {
    rotor,
    arm: sub3(scale3(rotor.hub, metresPerUnit), centerOfMass),
    axis: normalize3OrZero(rotor.axis),
    tiltAxis: rotor.tilt === undefined ? null : unitTiltAxis(rotor.tilt),
    law,
  };
}

export interface RotorOutput {
  /** N along the axis. */
  readonly thrust: number;
  /** N·m aerodynamic torque magnitude (the reaction on the body is -spin · torque about the axis). */
  readonly torque: number;
  /** W absorbed from the shaft. */
  readonly power: number;
  /** m/s: hub velocity along the thrust axis (inflow through the disc, positive when moving the way the thrust points). */
  readonly axialVelocity: number;
  readonly advanceRatio: number;
  /** J outside the table (coefficients held at its end) or, for a static pair, |J| > STATIC_ADVANCE_RATIO_LIMIT. */
  readonly outsideRange: boolean;
  /** World force at the hub, N. */
  readonly force: Vec3;
  /** World moment about the body's centre of mass, N·m: r × F, the reaction torque and the gyroscopic torque. */
  readonly moment: Vec3;
}

function coefficientsAt(runtime: RotorRuntime, j: number): { ct: number; cp: number; outside: boolean } {
  const { law } = runtime;
  if (law.kind === 'static')
    return { ct: law.thrustCoefficient, cp: law.powerCoefficient, outside: Math.abs(j) > STATIC_ADVANCE_RATIO_LIMIT };
  const { thrust, power } = law;
  const first = thrust.xs[0] ?? 0;
  const last = thrust.xs[thrust.xs.length - 1] ?? 0;
  const at = (curve: Curve): number => {
    const { value } = pchipEvaluate(curve.xs, curve.ys, curve.slopes, j);
    if (law.endSlopes !== true) return value;
    const endSlope = elementAt(curve.slopes, j < first ? 0 : curve.slopes.length - 1);
    return value + endSlope * (j < first ? j - first : Math.max(0, j - last));
  };
  return { ct: at(thrust), cp: at(power), outside: j < first || j > last };
}

/** Distance in J from a table end within which an operating point counts as sitting on it (a hover trimmed to round-off). */
const AT_TABLE_END = 1e-6;

/** Which end of its coefficient table the rotor works at (within 1e-6 in J), or null (inside, outside, or a static pair). */
export function tableEndAt(runtime: RotorRuntime, j: number): 'first' | 'last' | null {
  if (runtime.law.kind === 'static') return null;
  const [first, last] = validatedRange(runtime);
  return Math.abs(j - first) <= AT_TABLE_END ? 'first' : Math.abs(j - last) <= AT_TABLE_END ? 'last' : null;
}

/**
 * The rotor with its coefficient table continued along its end slopes. The held end value has a kink at the table end: a central difference across it
 * averages the slope of the data with 0 and halves every derivative of the rotor. For the linearisation of a rotor working AT an end only.
 */
export const withEndSlopes = (runtime: RotorRuntime): RotorRuntime =>
  runtime.law.kind === 'static' ? runtime : { ...runtime, law: { ...runtime.law, endSlopes: true } };

/** C_T and C_P at J = 0 (the hover / static coefficients the mixer inverts the rotor law with). */
export function staticCoefficients(runtime: RotorRuntime): { readonly ct: number; readonly cp: number } {
  const { ct, cp } = coefficientsAt(runtime, 0);
  return { ct, cp };
}

/** Validated advance-ratio range of a rotor's coefficients (FR-FLT-08): ±STATIC_ADVANCE_RATIO_LIMIT for a static pair, the table span else. */
export function validatedRange(runtime: RotorRuntime): readonly [number, number] {
  const { law } = runtime;
  if (law.kind === 'static') return [-STATIC_ADVANCE_RATIO_LIMIT, STATIC_ADVANCE_RATIO_LIMIT];
  const first = law.thrust.xs[0] ?? 0;
  const last = law.thrust.xs[law.thrust.xs.length - 1] ?? 0;
  return [first, last];
}

/** Tilt angle of a rotor with no servo run (simulate_motion): its initial angle, 0 for a fixed rotor, deg. */
export const initialTiltDeg = (runtime: RotorRuntime): number => (runtime.rotor.tilt === undefined ? 0 : runtime.rotor.tilt.initialDeg);

/**
 * Share of the thrust a rotor puts along the unit direction `along` at servo angle `tiltDeg` against its modelled axis: (a(θ) · along) / (a(0) · along);
 * 1 for a fixed rotor or θ = 0, 0 when the rotor has no component along `along` at 0 (the ratio is not defined).
 */
export function alongRatio(runtime: RotorRuntime, tiltDeg: number, along: Vec3): number {
  if (runtime.tiltAxis === null || tiltDeg === 0) return 1;
  const flat = dot3(runtime.axis, along);
  return flat === 0 ? 0 : dot3(tiltedAxis(runtime.axis, runtime.tiltAxis, tiltDeg), along) / flat;
}

/** Thrust axis in the body at tilt angle `tiltDeg`: the modelled axis for a fixed rotor or angle 0 (bit-identical to a rotor with no servo). */
function tiltedRuntimeAxis(runtime: RotorRuntime, tiltDeg: number): Vec3 {
  return runtime.tiltAxis === null || tiltDeg === 0 ? runtime.axis : tiltedAxis(runtime.axis, runtime.tiltAxis, tiltDeg);
}

/**
 * Rotor wrench at body state `body`: V_axial = (v + ω × r) · a, J = V_axial / (n D); T = C_T ρ n² D⁴ along a at the hub;
 * Q = C_P ρ n² D⁵ / (2π), reaction -s·Q·a; gyroscopic -ω × (I_s · 2πn · s · a); s = +1 for 'ccw'. `rpm` is the rotor's own constant speed
 * unless a flight controller commands it; `body.linearVelocity` is relative to the air (`airRelative` under wind). `tiltDeg` turns a, the thrust
 * and both torques with it, about the rotor's tilt axis (set_rotor_tilt; 0 = the modelled axis); `tiltRateDegS` adds the gyroscopic torque of the
 * servo's own turning, -(θ̇ k) × H.
 */
export function rotorOutput(
  runtime: RotorRuntime,
  body: BodyKinematics,
  rpm: number = runtime.rotor.rpm,
  tiltDeg: number = 0,
  tiltRateDegS: number = 0,
): RotorOutput {
  const { rotor } = runtime;
  const n = rpm / 60;
  const spin = rotor.spin === 'ccw' ? 1 : -1;
  const axis = rotate(body.orientation, tiltedRuntimeAxis(runtime, tiltDeg));
  const arm = rotate(body.orientation, runtime.arm);
  const omega = body.angularVelocity;
  const axialVelocity = dot3(add3(body.linearVelocity, cross3(omega, arm)), axis);
  const advanceRatio = n > 0 ? axialVelocity / (n * rotor.diameter) : 0;
  const { ct, cp, outside } = coefficientsAt(runtime, advanceRatio);
  const rho = rotor.airDensity;
  const thrust = ct * rho * n * n * pow(rotor.diameter, 4);
  const torque = (cp * rho * n * n * pow(rotor.diameter, 5)) / (2 * Math.PI);
  const force = scale3(axis, thrust);
  const momentum = scale3(axis, rotor.spinInertiaKgM2 * 2 * Math.PI * n * spin);
  // the rotor frame also turns by the servo: its angular velocity relative to the body is θ̇ k (k the tilt axis in the world)
  const turning =
    tiltRateDegS === 0 || runtime.tiltAxis === null
      ? omega
      : add3(omega, scale3(rotate(body.orientation, runtime.tiltAxis), (tiltRateDegS * Math.PI) / 180));
  const moment = sub3(add3(cross3(arm, force), scale3(axis, -spin * torque)), cross3(turning, momentum));
  return { thrust, torque, power: torque * 2 * Math.PI * n, axialVelocity, advanceRatio, outsideRange: outside, force, moment };
}

/** World drag force (N) at the centre of mass: -½ ρ CdA_i |v| v_i in the body axes (v relative to the air). */
export function bodyDragForce(drag: BodyDrag, body: BodyKinematics): Vec3 {
  const local = rotateInverse(body.orientation, body.linearVelocity);
  const speed = Math.hypot(local[0], local[1], local[2]);
  const k = -0.5 * drag.airDensity * speed;
  return rotate(body.orientation, [k * drag.cdaM2[0] * local[0], k * drag.cdaM2[1] * local[1], k * drag.cdaM2[2] * local[2]]);
}
