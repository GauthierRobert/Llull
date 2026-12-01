/** Tilting rotors (13 FLT-M6): set_rotor_tilt gives a rotor a tilt servo; the scenario's `tiltDeg` set-points, or a SITL servo channel, command it. */

import type { CommandResult } from '@core/commands/types';
import { defineCommand, vec3, z } from '@core/commands/schema';
import { changed, failer } from '@core/commands/noop';
import { flightOf, type FlightModel } from '../flight/model';
import {
  clampTiltDeg,
  hasServoPower,
  MAX_TILT_CHANNEL,
  servoNoLoadRateDegS,
  tiltAxisProblem,
  tiltProblem,
  type RotorTilt,
} from '../flight/rotorTilt';

const format = (value: number): string => value.toPrecision(4);

/** Why angle `angle` for rotor `rotorId` is not valid on `bodyId` (a rotor without a servo, on another body, outside the servo limits), or null; `when` ends the limit message. */
function tiltAngleProblem(flight: FlightModel, bodyId: string, rotorId: string, angle: number, when: string): string | null {
  const rotor = Object.hasOwn(flight.rotors, rotorId) ? flight.rotors[rotorId] : undefined;
  if (rotor?.tilt === undefined) return `'${rotorId}' is not a rotor with a tilt servo (set_rotor_tilt first)`;
  if (rotor.bodyId !== bodyId) return `rotor '${rotorId}' is on body '${rotor.bodyId}', not '${bodyId}'`;
  if (!(angle >= rotor.tilt.minDeg && angle <= rotor.tilt.maxDeg))
    return `tilt ${angle}° of '${rotorId}'${when} is outside its servo limits [${rotor.tilt.minDeg}, ${rotor.tilt.maxDeg}]°`;
  return null;
}

/** Why a set-point's tilt command is not valid for `bodyId`, or null. */
export function tiltCommandProblem(
  flight: FlightModel,
  bodyId: string,
  setpoints: ReadonlyArray<{ readonly t: number; readonly tiltDeg?: Record<string, number> | undefined }>,
): string | null {
  for (const setpoint of setpoints)
    for (const [rotorId, angle] of Object.entries(setpoint.tiltDeg ?? {})) {
      const problem = tiltAngleProblem(flight, bodyId, rotorId, angle, ` at t = ${setpoint.t} s`);
      if (problem !== null) return problem;
    }
  return null;
}

/** Why the `tiltDeg` angles of a trim / linearisation are not valid for `bodyId`, or null. */
export function tiltAnglesProblem(flight: FlightModel, bodyId: string, angles: Readonly<Record<string, number>>): string | null {
  for (const [rotorId, angle] of Object.entries(angles)) {
    const problem = tiltAngleProblem(flight, bodyId, rotorId, angle, '');
    if (problem !== null) return problem;
  }
  return null;
}

/**
 * @affects replaces doc.flight.rotors[rotor].tilt (affected: [rotorId])
 * @invariant the thrust axis, reaction torque and gyroscopic torque turn by the angle about `axis`; the hub, the body mass and inertia do not move
 * @invariant no channel and no scenario command = the servo holds initialDeg (a rotor with initialDeg 0 behaves bit-identically to a fixed rotor)
 * @failure unknown rotor, zero / parallel axis, narrowed limits that exclude an existing scenario tilt command, inverted / empty limits, initial angle outside the limits, rate or time constant <= 0, channel outside 1..16 -> no-op
 */
export const setRotorTilt = defineCommand({
  name: 'set_rotor_tilt',
  description:
    'Give a rotor a tilt servo (tilt-rotor / tilt-wing VTOL, 13 FLT-M6). The thrust axis a, the reaction torque and the gyroscopic torque of the rotor turn by the ' +
    'angle θ about `axis` (body-fixed, right-hand rule, at the modelled pose; θ = 0 is the rotor `axis` of add_rotor); the hub does not move, so a rotor ' +
    'tilted by θ about an axis perpendicular to its thrust axis gives the body a thrust component T·sin θ across the axis and T·cos θ along it (T = Ct·ρ·n²·D⁴). ' +
    'The servo takes θ toward its command (clamped to [minDeg, maxDeg]) as a first-order lag θ += (cmd - θ)(1 - e^(-Δt/τ)) with τ = `timeConstantS`, then limits the speed to ' +
    '`rateDegS`: give either or both (neither = instantaneous). The command comes from run_flight / flight_report set-points (define_flight_scenario `tiltDeg` per rotor id) or, in SITL (sitl_bridge, llull sitl), ' +
    'from servo output `channel` (1-based; ArduPilot PWM 1000..2000 us -> minDeg..maxDeg, PX4 control index channel - 1: -1..1 (default) or 0..1 (`controlRange` unipolar) -> minDeg..maxDeg); the channel must not be one of the rotor motor outputs ' +
    '(outputs 1..N in rotor order). Without a command the angle holds `initialDeg` (default 0 clamped into the limits). run_flight reports finalTiltDeg per rotor and, with detail "series", rotors[id].tiltDeg per sample. ' +
    "The gyroscopic torque of the servo turning itself, -(θ̇ k) × H, is included. Not modelled: the mass and inertia of the tilting parts do not move with the angle, servo electrical power is counted only with holdPowerW / energyPerDegJ. With stallTorqueNm (+ noLoadRateDegS or rateDegS) the servo has a DC torque limit (FLT-D55): the hinge moment about the axis is thrustArmM·T − s·Q·(k·a) − k·(ω × H) (thrust arm, shaft reaction, gyroscopic term of the spinning rotor under body rate; the tilting parts are massless, no aero), the servo must supply its negative, available torque stallTorqueNm·(1 − |ω|/noLoadRateDegS) while driving and stallTorqueNm while braking; when the demand exceeds it the servo slows to the speed where they match, stalls at stallTorqueNm, and is back-driven past it at noLoadRateDegS·(|M|/stallTorqueNm − 1). The torque model caps an instantaneous or lag-only servo at the no-load speed; sitl_bridge, trim_flight, linearize_flight and estimate_endurance ignore the limit. run_flight reports peakHingeMomentNm, servoStallTime, servoMechanicalEnergyJ per rotor and warns FLT_TILT_SERVO_SATURATED. The closed-loop mixer is rebuilt from each controlled rotor's current angle (an explicit `mixer` is flown as given), trim_flight / linearize_flight take `tiltDeg` per rotor (default initialDeg) and the SITL hover PWM uses initialDeg. " +
    'Replaces an earlier tilt of the same rotor. Returns the rotor id in affected[0].',
  params: z.object({
    rotor: z.string().describe('Id of the rotor (add_rotor).'),
    axis: vec3(
      'Tilt axis, body-fixed at the modelled pose (world coordinates at the modelled pose, like the rotor axis). Need not be unit; must not be parallel to the rotor thrust axis.',
    ),
    minDeg: z.number().min(-180).max(180).describe('Lower angle limit, deg. Must be below maxDeg.'),
    maxDeg: z.number().min(-180).max(180).describe('Upper angle limit, deg.'),
    initialDeg: z
      .number()
      .optional()
      .describe(
        'Angle at t = 0 (unless the t = 0 set-point commands it) and while nothing commands the servo, deg. Default 0 (clamped into the limits); must lie inside the limits when given.',
      ),
    rateDegS: z.number().positive().optional().describe('Largest servo speed, deg/s (> 0). With timeConstantS both apply.'),
    timeConstantS: z
      .number()
      .positive()
      .optional()
      .describe('First-order lag time constant of the servo, s (> 0); the angle reaches 63.2 % of a step after one time constant.'),
    channel: z
      .number()
      .int()
      .min(1)
      .max(MAX_TILT_CHANNEL)
      .optional()
      .describe(
        'SITL servo output (1-based) that commands the angle, 1..16; not one of the motor outputs. Default none (the SITL servo holds initialDeg).',
      ),
    controlRange: z
      .enum(['bipolar', 'unipolar'])
      .optional()
      .describe(
        'PX4 only: the control of `channel` spans -1..1 ("bipolar", default) or 0..1 ("unipolar"). ArduPilot is always PWM 1000..2000.',
      ),
    holdPowerW: z
      .number()
      .min(0)
      .optional()
      .describe(
        'Electrical power the servo draws while powered (quiescent + holding torque), W (>= 0): datasheet V · I_idle. Part of llull servo power model P = holdPowerW + energyPerDegJ · |θ̇|; absent = the servo is not counted.',
      ),
    energyPerDegJ: z
      .number()
      .min(0)
      .optional()
      .describe(
        'Electrical energy per degree of travel, J/deg (>= 0): the moving servo draws energyPerDegJ · |θ̇| W on top of holdPowerW; datasheet (V · I_moving − holdPowerW) / slew speed in deg/s. Absent = 0.',
      ),
    stallTorqueNm: z
      .number()
      .positive()
      .optional()
      .describe(
        'Servo stall torque about the tilt axis, N·m (> 0; datasheet stall torque). Turns on the torque model (FLT-D55): the hinge moment is computed each step and the servo speed is reduced, stalled or back-driven when it exceeds the available torque. Needs noLoadRateDegS or rateDegS. Absent = an ideal servo.',
      ),
    noLoadRateDegS: z
      .number()
      .positive()
      .optional()
      .describe(
        'Servo no-load speed, deg/s (> 0; datasheet), used with stallTorqueNm; available torque is stallTorqueNm · (1 − |ω| / noLoadRateDegS). Absent = rateDegS is the no-load speed. rateDegS must not exceed it.',
      ),
    thrustArmM: z
      .number()
      .optional()
      .describe(
        'Signed lever arm of the rotor thrust line about the tilt axis, m: thrust T loads the hinge with thrustArmM · T about +axis (right-hand rule). Default 0 (thrust through the axis, the modelled hub is on the axis). Needs stallTorqueNm.',
      ),
  }),
  run: (doc, params): CommandResult => {
    const fail = failer(doc, 'set_rotor_tilt');
    const flight = flightOf(doc);
    const rotor = Object.hasOwn(flight.rotors, params.rotor) ? flight.rotors[params.rotor] : undefined;
    if (rotor === undefined) return fail(`no rotor '${params.rotor}' (add_rotor first)`);
    const seed: RotorTilt = {
      axis: params.axis,
      minDeg: params.minDeg,
      maxDeg: params.maxDeg,
      initialDeg: params.initialDeg === undefined ? 0 : params.initialDeg,
      ...(params.rateDegS === undefined ? {} : { rateDegS: params.rateDegS }),
      ...(params.timeConstantS === undefined ? {} : { timeConstantS: params.timeConstantS }),
      ...(params.channel === undefined ? {} : { channel: params.channel }),
      ...(params.controlRange === undefined ? {} : { controlRange: params.controlRange }),
      ...(params.holdPowerW === undefined ? {} : { holdPowerW: params.holdPowerW }),
      ...(params.energyPerDegJ === undefined ? {} : { energyPerDegJ: params.energyPerDegJ }),
      ...(params.stallTorqueNm === undefined ? {} : { stallTorqueNm: params.stallTorqueNm }),
      ...(params.noLoadRateDegS === undefined ? {} : { noLoadRateDegS: params.noLoadRateDegS }),
      ...(params.thrustArmM === undefined ? {} : { thrustArmM: params.thrustArmM }),
    };
    const tilt: RotorTilt = params.initialDeg === undefined ? { ...seed, initialDeg: clampTiltDeg(seed, 0) } : seed;
    const problem = tiltProblem(tilt);
    if (problem !== null) return fail(problem);
    const axisFault = tiltAxisProblem(rotor.axis, tilt.axis);
    if (axisFault !== null) return fail(`rotor '${params.rotor}': ${axisFault}`);
    const next: FlightModel = { ...flight, rotors: { ...flight.rotors, [params.rotor]: { ...rotor, tilt } } };
    for (const scenario of Object.values(flight.scenarios ?? {})) {
      const clash = tiltCommandProblem(next, scenario.bodyId, scenario.setpoints);
      if (clash !== null) return fail(`scenario '${scenario.id}' commands this tilt: ${clash}; redefine the scenario first`);
    }
    const servo = [
      ...(tilt.timeConstantS === undefined ? [] : [`lag τ ${format(tilt.timeConstantS)} s`]),
      ...(tilt.rateDegS === undefined ? [] : [`rate limit ${format(tilt.rateDegS)} deg/s`]),
    ];
    return changed(
      { ...doc, flight: next },
      `set_rotor_tilt: rotor '${params.rotor}' tilts about [${tilt.axis.join(', ')}] within [${tilt.minDeg}, ${tilt.maxDeg}]° from ${format(tilt.initialDeg)}°, ` +
        `${servo.length === 0 ? 'instantaneous servo' : servo.join(', ')}, ` +
        `${tilt.channel === undefined ? 'no SITL channel (commanded by scenario tiltDeg set-points)' : `SITL channel ${tilt.channel}`}; ` +
        `${hasServoPower(tilt) ? `servo power ${format(tilt.holdPowerW ?? 0)} W + ${format(tilt.energyPerDegJ ?? 0)} J/deg · |θ̇|` : 'servo power not modelled'}${
          tilt.stallTorqueNm === undefined
            ? ''
            : `; torque limit ${format(tilt.stallTorqueNm)} N·m, no-load ${format(servoNoLoadRateDegS(tilt))} deg/s, thrust arm ${format(tilt.thrustArmM === undefined ? 0 : tilt.thrustArmM)} m`
        }; mass / inertia of the tilting parts are not modelled.`,
      [params.rotor],
    );
  },
});
