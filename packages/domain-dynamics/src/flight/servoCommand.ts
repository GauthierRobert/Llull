/** Servo command lookup shared by the pivot servos (`pivotDeg`) and the rotor tilt servos (`tiltDeg`) of a scenario's set-points. */

import type { FlightSetpoint } from './controlModel';

/** Command of servo `id` at time t: the last set-point at or before t whose `field` names it, else `fallback`, deg. */
export function servoCommand(
  setpoints: readonly FlightSetpoint[],
  field: 'pivotDeg' | 'tiltDeg',
  id: string,
  t: number,
  fallback: number,
): number {
  let command = fallback;
  for (const setpoint of setpoints) {
    if (setpoint.t > t + 1e-9) break;
    const commands = setpoint[field];
    const named = commands !== undefined && Object.hasOwn(commands, id) ? commands[id] : undefined;
    if (named !== undefined) command = named;
  }
  return command;
}
