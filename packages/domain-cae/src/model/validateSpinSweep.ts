/** Value validation of the `spinSweep` of one raw analysis case (untrusted file data; 14 FLL-D25). */

import { SPIN_SWEEP_MAX_SPEEDS } from '@core/model/spinSweep';
import { isRecord } from '@lib/isRecord';

const isVector = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === 'number' && Number.isFinite(component));

const isSpeed = (speed: unknown, previous: unknown): boolean =>
  typeof speed === 'number' &&
  Number.isFinite(speed) &&
  speed > 0 &&
  (previous === undefined || (typeof previous === 'number' && speed > previous));

/** Errors of `spinSweep` of a raw case; empty when it is absent or well formed (modal case, non-zero finite axis, finite point, 1..cap strictly increasing positive rpm, text rotorId). */
export function spinSweepErrors(analysisCase: Record<string, unknown>, where: string): string[] {
  const sweep = analysisCase['spinSweep'];
  if (sweep === undefined) return [];
  if (!isRecord(sweep)) return [`${where}: spinSweep must be a record`];
  const errors: string[] = [];
  if (analysisCase['type'] !== 'modal') errors.push(`${where}: only modal cases carry a spinSweep`);
  const band = analysisCase['frequencyRangeHz'];
  if (isRecord(band) && band['min'] !== undefined)
    errors.push(`${where}: a spinSweep cannot be combined with a frequencyRangeHz minimum (the spun tables would shift mode positions)`);
  const { axis, point, rpm, rotorId, gyroscopic } = sweep;
  if (gyroscopic !== undefined && typeof gyroscopic !== 'boolean') errors.push(`${where}: spinSweep.gyroscopic must be true or false`);
  if (gyroscopic === true && isRecord(band))
    errors.push(
      `${where}: a gyroscopic spinSweep cannot be combined with frequencyRangeHz (the complex step would not match the perturbation modes)`,
    );
  if (!isVector(axis) || axis.every((component) => component === 0))
    errors.push(`${where}: spinSweep.axis must be a finite non-zero [x, y, z]`);
  if (!isVector(point)) errors.push(`${where}: spinSweep.point must be a finite [x, y, z]`);
  if (rotorId !== undefined && (typeof rotorId !== 'string' || rotorId === ''))
    errors.push(`${where}: spinSweep.rotorId must be non-empty text`);
  if (!Array.isArray(rpm) || rpm.length === 0 || rpm.length > SPIN_SWEEP_MAX_SPEEDS)
    errors.push(`${where}: spinSweep.rpm must hold 1 to ${SPIN_SWEEP_MAX_SPEEDS} speeds`);
  else if (!rpm.every((speed: unknown, index: number) => isSpeed(speed, rpm[index - 1])))
    errors.push(`${where}: spinSweep.rpm must be finite, above 0 and strictly increasing`);
  return errors;
}
