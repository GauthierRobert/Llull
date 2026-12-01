/**
 * Tilting rotors (13 FLT-M6): the servo that turns a rotor's thrust axis about a body-fixed tilt axis. The state is one angle per rotor
 * (deg, 0 = the rotor's modelled `axis`); the servo law, the angle -> axis rotation and the SITL channel decoding are pure functions here.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, dot3, normalize3OrZero, scale3 } from '@lib/vec3';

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
  /** Angle at t = 0 (run_flight, simulate_motion) and while no command reaches the servo, deg. */
  readonly initialDeg: number;
  readonly rateDegS?: number | undefined;
  readonly timeConstantS?: number | undefined;
  /** SITL servo output that commands the angle (ArduPilot PWM 1000..2000 -> minDeg..maxDeg; PX4 control per `controlRange`). Absent = not commanded by a peer. */
  readonly channel?: number | undefined;
  /** PX4 control span of the channel: 'bipolar' -1..1 (default), 'unipolar' 0..1; both map linearly onto minDeg..maxDeg. */
  readonly controlRange?: 'bipolar' | 'unipolar' | undefined;
}

export const clampTiltDeg = (tilt: RotorTilt, deg: number): number => Math.min(tilt.maxDeg, Math.max(tilt.minDeg, deg));

/** Why `tilt` is not a valid servo, or null. */
export function tiltProblem(tilt: RotorTilt): string | null {
  if (Math.hypot(tilt.axis[0], tilt.axis[1], tilt.axis[2]) < 1e-12) return 'tilt axis must be non-zero';
  if (!(tilt.minDeg < tilt.maxDeg)) return `tilt limits are inverted or empty: minDeg ${tilt.minDeg} must be below maxDeg ${tilt.maxDeg}`;
  if (!(Math.abs(tilt.minDeg) <= 180 && Math.abs(tilt.maxDeg) <= 180)) return 'tilt limits must lie within [-180, 180] deg';
  if (!(tilt.initialDeg >= tilt.minDeg && tilt.initialDeg <= tilt.maxDeg))
    return `initial tilt ${tilt.initialDeg} deg is outside the limits [${tilt.minDeg}, ${tilt.maxDeg}]`;
  if (tilt.rateDegS !== undefined && !(tilt.rateDegS > 0)) return 'tilt rate limit must be > 0 deg/s';
  if (tilt.timeConstantS !== undefined && !(tilt.timeConstantS > 0)) return 'tilt time constant must be > 0 s';
  if (tilt.channel !== undefined && !(Number.isInteger(tilt.channel) && tilt.channel >= 1 && tilt.channel <= MAX_TILT_CHANNEL))
    return `tilt channel ${tilt.channel} is outside 1..${MAX_TILT_CHANNEL}`;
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

/** PWM (µs) a PX4 actuator control `value` stands for on this tilt's channel: bipolar -1..1 or unipolar 0..1 onto 1000..2000 (non-finite = mid-range). */
export function pwmOfTiltControl(tilt: RotorTilt, value: number): number {
  const unit = tilt.controlRange === 'unipolar' ? value : (value + 1) / 2;
  return 1000 + 1000 * (Number.isFinite(unit) ? Math.min(1, Math.max(0, unit)) : 0.5);
}

/** Command of tilt servo `rotorId` at time t: the last set-point at or before t that names it, else `fallback`, deg. */
export function tiltCommand(
  setpoints: ReadonlyArray<{ readonly t: number; readonly tiltDeg?: Readonly<Record<string, number>> }>,
  rotorId: string,
  t: number,
  fallback: number,
): number {
  let command = fallback;
  for (const setpoint of setpoints) {
    if (setpoint.t > t + 1e-9) break;
    const named = setpoint.tiltDeg !== undefined && Object.hasOwn(setpoint.tiltDeg, rotorId) ? setpoint.tiltDeg[rotorId] : undefined;
    if (named !== undefined) command = named;
  }
  return command;
}
