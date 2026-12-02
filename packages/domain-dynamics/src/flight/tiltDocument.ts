/** Load-time validation of rotor tilt servos and the scenario tilt commands (13 FLT-M6): the zod schemas and the checks it cannot express. */

import { z } from '@core/commands/schema';
import { isRecord } from '@lib/isRecord';
import { MAX_TILT_CHANNEL, tiltAxisProblem, tiltProblem, type RotorTilt } from './rotorTilt';

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const tiltSchema = z.strictObject({
  axis: z.tuple([z.number(), z.number(), z.number()]),
  minDeg: z.number(),
  maxDeg: z.number(),
  initialDeg: z.number(),
  rateDegS: z.number().positive().optional(),
  timeConstantS: z.number().positive().optional(),
  channel: z.number().int().min(1).max(MAX_TILT_CHANNEL).optional(),
  controlRange: z.enum(['bipolar', 'unipolar']).optional(),
  holdPowerW: z.number().min(0).optional(),
  energyPerDegJ: z.number().min(0).optional(),
  stallTorqueNm: z.number().positive().optional(),
  noLoadRateDegS: z.number().positive().optional(),
  thrustArmM: z.number().optional(),
});

export const tiltCommandsSchema = z.record(z.string().trim().min(1), z.number()).optional();

/** Reserved record keys among the tilt commands of the raw flight slice's scenarios (zod would drop an own "__proto__" key). */
export function reservedTiltKeys(slice: unknown): string[] {
  const scenarios = isRecord(slice) && isRecord(slice['scenarios']) ? slice['scenarios'] : {};
  return Object.entries(scenarios).flatMap(([key, scenario]) => {
    const setpoints = isRecord(scenario) && Array.isArray(scenario['setpoints']) ? scenario['setpoints'] : [];
    return setpoints.flatMap((setpoint: unknown, k) => {
      const commands = isRecord(setpoint) && isRecord(setpoint['tiltDeg']) ? setpoint['tiltDeg'] : {};
      return Object.keys(commands)
        .filter((name) => RESERVED_KEYS.has(name))
        .map((name) => `flight.scenarios.${key}.setpoints.${k}.tiltDeg.${name}: reserved key`);
    });
  });
}

interface TiltSlice {
  readonly rotors: Readonly<
    Record<string, { readonly bodyId: string; readonly axis: readonly [number, number, number]; readonly tilt?: RotorTilt | undefined }>
  >;
  readonly scenarios?:
    | Readonly<
        Record<
          string,
          {
            readonly bodyId: string;
            readonly setpoints: ReadonlyArray<{ readonly t: number; readonly tiltDeg?: Record<string, number> | undefined }>;
          }
        >
      >
    | undefined;
}

/** Tilt servo and tilt command problems of a parsed flight slice: invalid servo, a command naming a rotor without a servo / on another body / outside its limits. */
export function tiltErrors(slice: TiltSlice): string[] {
  const errors: string[] = [];
  for (const [key, rotor] of Object.entries(slice.rotors)) {
    const problem = rotor.tilt === undefined ? null : (tiltAxisProblem(rotor.axis, rotor.tilt.axis) ?? tiltProblem(rotor.tilt));
    if (problem !== null) errors.push(`flight.rotors.${key}.tilt: ${problem}`);
  }
  for (const [key, scenario] of Object.entries(slice.scenarios ?? {}))
    scenario.setpoints.forEach((setpoint, k) => {
      for (const [rotorId, angle] of Object.entries(setpoint.tiltDeg ?? {})) {
        const at = `flight.scenarios.${key}.setpoints.${k}.tiltDeg.${rotorId}`;
        const rotor = Object.hasOwn(slice.rotors, rotorId) ? slice.rotors[rotorId] : undefined;
        if (rotor?.tilt === undefined) errors.push(`${at}: '${rotorId}' is not a rotor with a tilt servo`);
        else if (rotor.bodyId !== scenario.bodyId) errors.push(`${at}: rotor '${rotorId}' is on another body`);
        else if (!(angle >= rotor.tilt.minDeg && angle <= rotor.tilt.maxDeg))
          errors.push(`${at}: ${angle} deg is outside the servo limits`);
      }
    });
  return errors;
}
