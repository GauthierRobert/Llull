/**
 * Tilting rotors (13 FLT-M6): the servo that turns a rotor's thrust axis about a body-fixed tilt axis. The state is one angle per rotor
 * (deg, 0 = the rotor's modelled `axis`); the servo law, the angle -> axis rotation and the SITL channel decoding are pure functions here.
 */

import type { Vec3 } from '@core/model/vectors';
import type { FlightSetpoint } from './controlModel';
import { servoCommand } from './servoCommand';
import { add3, cross3, dot3, len3, normalize3OrZero, scale3 } from '@lib/vec3';

/** Servo outputs a SITL peer can address (ArduPilot's JSON packet carries 16 or 32 PWM channels; PX4's HIL_ACTUATOR_CONTROLS 16 controls). */
export const MAX_TILT_CHANNEL = 16;

/**
 * Tilt servo of a rotor: the thrust axis, the reaction torque and the gyroscopic torque turn by the angle θ about `axis` (right-hand rule,
 * body-fixed, at the modelled pose); the hub stays put. The servo moves the angle toward its command as a first-order lag
 * (`timeConstantS`) whose speed is capped at `rateDegS` (either may be absent; both absent = instantaneous).
 * @invariant axis non-zero; minDeg <= initialDeg <= maxDeg; |minDeg|, |maxDeg| <= 180; rateDegS > 0 and timeConstantS > 0 when present;
 *            channel a whole number 1..MAX_TILT_CHANNEL, 1-based servo output (PX4: control index channel - 1)
 */
export interface RotorTilt {
  readonly axis: Vec3;
  readonly minDeg: number;
  readonly maxDeg: number;
  /** Angle at t = 0 (run_flight, simulate_motion) unless the t = 0 set-point commands it, and while no command reaches the servo, deg. */
  readonly initialDeg: number;
  readonly rateDegS?: number | undefined;
  readonly timeConstantS?: number | undefined;
  /** SITL servo output that commands the angle (ArduPilot PWM 1000..2000 -> minDeg..maxDeg; PX4 control per `controlRange`). Absent = not commanded by a peer. */
  readonly channel?: number | undefined;
  /** PX4 control span of the channel: 'bipolar' -1..1 (default), 'unipolar' 0..1; both map linearly onto minDeg..maxDeg. */
  readonly controlRange?: 'bipolar' | 'unipolar' | undefined;
  /** Electrical power the servo draws whenever it is powered (quiescent + holding torque), W. Absent = 0 (llull's servo power model, see `servoPowerW`). */
  readonly holdPowerW?: number | undefined;
  /** Electrical energy per degree of travel, J/deg: the moving servo draws `energyPerDegJ · |θ̇|` W on top of `holdPowerW`. Absent = 0. */
  readonly energyPerDegJ?: number | undefined;
  /** Stall torque of the servo about the tilt axis, N·m (FLT-D55). Absent = an ideal servo that reaches its command whatever the hinge moment. */
  readonly stallTorqueNm?: number | undefined;
  /** No-load speed of the servo, deg/s (FLT-D55); absent = `rateDegS` is the no-load speed. Needs `stallTorqueNm`; not below `rateDegS`. */
  readonly noLoadRateDegS?: number | undefined;
  /** Signed lever arm of the thrust line about the tilt axis, m: the thrust T loads the hinge with `thrustArmM · T` about +k (FLT-D55). Absent = 0 (thrust through the axis). Needs `stallTorqueNm`. */
  readonly thrustArmM?: number | undefined;
}

/**
 * Electrical power of the servo moving at `rateDegS` (deg/s, signed), W: P = holdPowerW + energyPerDegJ · |θ̇| (llull's choice: a servo at constant load torque
 * does mechanical work proportional to its travel, so its excess draw over holding is linear in speed; read holdPowerW as V · I_idle and energyPerDegJ as
 * (V · I_moving − holdPowerW) / slew speed from a datasheet). It is drawn from the powertrain feeding the rotor, at the bus (no converter loss).
 */
export const servoPowerW = (tilt: RotorTilt, rateDegS: number): number =>
  (tilt.holdPowerW === undefined ? 0 : tilt.holdPowerW) + (tilt.energyPerDegJ === undefined ? 0 : tilt.energyPerDegJ * Math.abs(rateDegS));

/** The servo has an electrical power model (either parameter given): its draw is booked. */
export const hasServoPower = (tilt: RotorTilt): boolean => tilt.holdPowerW !== undefined || tilt.energyPerDegJ !== undefined;

/** The servo has a torque model (FLT-D55): its speed follows the hinge moment. */
export const hasServoTorque = (tilt: RotorTilt): boolean => tilt.stallTorqueNm !== undefined;

/** No-load speed of a servo with a torque model, deg/s: `noLoadRateDegS`, else `rateDegS`, else 0 (no valid servo). */
export const servoNoLoadRateDegS = (tilt: RotorTilt): number =>
  tilt.noLoadRateDegS !== undefined ? tilt.noLoadRateDegS : tilt.rateDegS === undefined ? 0 : tilt.rateDegS;

export const clampTiltDeg = (tilt: RotorTilt, deg: number): number => Math.min(tilt.maxDeg, Math.max(tilt.minDeg, deg));

/** Why `tilt` is not a valid servo, or null. */
export function tiltProblem(tilt: RotorTilt): string | null {
  if (!(tilt.minDeg < tilt.maxDeg)) return `tilt limits are inverted or empty: minDeg ${tilt.minDeg} must be below maxDeg ${tilt.maxDeg}`;
  if (!(Math.abs(tilt.minDeg) <= 180 && Math.abs(tilt.maxDeg) <= 180)) return 'tilt limits must lie within [-180, 180] deg';
  if (!(tilt.initialDeg >= tilt.minDeg && tilt.initialDeg <= tilt.maxDeg))
    return `initial tilt ${tilt.initialDeg} deg is outside the limits [${tilt.minDeg}, ${tilt.maxDeg}]`;
  if (tilt.rateDegS !== undefined && !(tilt.rateDegS > 0)) return 'tilt rate limit must be > 0 deg/s';
  if (tilt.timeConstantS !== undefined && !(tilt.timeConstantS > 0)) return 'tilt time constant must be > 0 s';
  if (tilt.channel !== undefined && !(Number.isInteger(tilt.channel) && tilt.channel >= 1 && tilt.channel <= MAX_TILT_CHANNEL))
    return `tilt channel ${tilt.channel} is outside 1..${MAX_TILT_CHANNEL}`;
  if (tilt.holdPowerW !== undefined && !(Number.isFinite(tilt.holdPowerW) && tilt.holdPowerW >= 0))
    return `servo hold power ${tilt.holdPowerW} W must be finite and >= 0`;
  if (tilt.energyPerDegJ !== undefined && !(Number.isFinite(tilt.energyPerDegJ) && tilt.energyPerDegJ >= 0))
    return `servo energy per degree ${tilt.energyPerDegJ} J/deg must be finite and >= 0`;
  return servoTorqueProblem(tilt);
}

/** Why the torque-model fields of `tilt` are invalid (FLT-D55), or null. */
function servoTorqueProblem(tilt: RotorTilt): string | null {
  const { stallTorqueNm, noLoadRateDegS, thrustArmM, rateDegS } = tilt;
  if (stallTorqueNm === undefined) {
    if (noLoadRateDegS !== undefined) return 'noLoadRateDegS needs stallTorqueNm (the torque model is off without it)';
    return thrustArmM === undefined ? null : 'thrustArmM needs stallTorqueNm (the hinge moment is only computed with a torque model)';
  }
  if (!(Number.isFinite(stallTorqueNm) && stallTorqueNm > 0)) return `servo stall torque ${stallTorqueNm} N·m must be finite and > 0`;
  if (noLoadRateDegS !== undefined && !(Number.isFinite(noLoadRateDegS) && noLoadRateDegS > 0))
    return `servo no-load rate ${noLoadRateDegS} deg/s must be finite and > 0`;
  if (noLoadRateDegS === undefined && rateDegS === undefined)
    return 'a servo torque model needs noLoadRateDegS or rateDegS (the no-load speed)';
  if (noLoadRateDegS !== undefined && rateDegS !== undefined && rateDegS > noLoadRateDegS)
    return `rateDegS ${rateDegS} deg/s is above the no-load rate ${noLoadRateDegS} deg/s`;
  if (thrustArmM !== undefined && !Number.isFinite(thrustArmM)) return `thrust arm ${thrustArmM} m must be finite`;
  return null;
}

/**
 * Angle after one step of `dt` s toward `targetDeg` (clamped to the limits): exact first-order lag, θ + (target - θ)(1 - e^(-dt/τ)), then
 * the rate cap |Δθ| <= rateDegS · dt. A held command reaches 1 - e^-1 = 63.2 % of the step at t = τ; a rate-limited step takes Δθ / rate.
 */
export function stepTiltDeg(tilt: RotorTilt, currentDeg: number, targetDeg: number, dt: number): number {
  const error = clampTiltDeg(tilt, targetDeg) - currentDeg;
  const lagged = tilt.timeConstantS === undefined ? error : error * (1 - Math.exp(-dt / tilt.timeConstantS));
  const reach = tilt.rateDegS === undefined ? Infinity : tilt.rateDegS * dt;
  return currentDeg + Math.min(reach, Math.max(-reach, lagged));
}

/** `axis` turned by `deg` about the unit vector `about` (Rodrigues): a cos θ + (k × a) sin θ + k (k · a)(1 - cos θ). */
export function tiltedAxis(axis: Vec3, about: Vec3, deg: number): Vec3 {
  const angle = (deg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return add3(add3(scale3(axis, cos), scale3(cross3(about, axis), sin)), scale3(about, dot3(about, axis) * (1 - cos)));
}

/** Unit tilt axis (zero vector for a degenerate one: such a tilt is refused at the command). */
export const unitTiltAxis = (tilt: RotorTilt): Vec3 => normalize3OrZero(tilt.axis);

/** Servo command (deg) of an ArduPilot servo output `pwm` (µs): linear 1000..2000 -> minDeg..maxDeg; null = no signal (< 500 µs or not finite). */
export function tiltDegOfPwm(tilt: RotorTilt, pwm: number): number | null {
  if (!(pwm >= 500)) return null;
  const fraction = Math.min(1, Math.max(0, (pwm - 1000) / 1000));
  return tilt.minDeg + fraction * (tilt.maxDeg - tilt.minDeg);
}

/**
 * PWM (µs) a PX4 actuator control `value` stands for on this tilt's channel: bipolar -1..1 or unipolar 0..1 onto 1000..2000; a non-finite control is
 * no signal (0 µs: the servo holds, as an ArduPilot channel below 500 µs). Controls are read whether or not PX4 is armed (a servo keeps its trim
 * while disarmed: PX4 sends its disarmed / trim value there, 0 = mid-range for a bipolar control).
 */
export function pwmOfTiltControl(tilt: RotorTilt, value: number): number {
  if (!Number.isFinite(value)) return 0;
  const unit = tilt.controlRange === 'unipolar' ? value : (value + 1) / 2;
  return 1000 + 1000 * Math.min(1, Math.max(0, unit));
}

/** Why a tilt axis cannot turn a rotor whose thrust axis is `rotorAxis` (zero, not finite, or parallel to it), or null; compared normalised, so huge axes do not overflow. */
export function tiltAxisProblem(rotorAxis: Vec3, tiltAxis: Vec3): string | null {
  const scale = Math.max(Math.abs(tiltAxis[0]), Math.abs(tiltAxis[1]), Math.abs(tiltAxis[2]));
  const rotorScale = Math.max(Math.abs(rotorAxis[0]), Math.abs(rotorAxis[1]), Math.abs(rotorAxis[2]));
  if (!(scale > 1e-12) || !Number.isFinite(scale)) return 'tilt axis must be non-zero and finite';
  const k = normalize3OrZero(scale3(tiltAxis, 1 / scale));
  const a = normalize3OrZero(scale3(rotorAxis, 1 / rotorScale));
  return len3(cross3(k, a)) < 1e-6 ? 'tilt axis is parallel to the rotor thrust axis: tilting about it would not turn the thrust' : null;
}

/** Command of tilt servo `rotorId` at time t (the scenario's `tiltDeg` set-points), else `fallback`, deg. */
export const tiltCommand = (setpoints: readonly FlightSetpoint[], rotorId: string, t: number, fallback: number): number =>
  servoCommand(setpoints, 'tiltDeg', rotorId, t, fallback);
