// What the Flight panel reads about tilting rotors from `run_flight`: per rotor `rotors[id]` (finalTiltDeg, servoEnergyJ, peakHingeMomentNm,
// servoStallTime, servoMechanicalEnergyJ), `series.rotors[id].tiltDeg` and `control.mixerFallbackTicks`. Reshaping only; nothing is computed here
// but the peak of a series.

import { isRecord } from '@lib/isRecord';

/** One tilting rotor of a run; the servo fields are present only when the servo has the matching model (power / torque). */
export interface TiltRotorResult {
  readonly rotorId: string;
  readonly finalDeg: number;
  /** Largest |angle| of the sampled series (the series is the sample of the run, not every physics step); null without a series. */
  readonly peakDeg: number | null;
  readonly series: readonly number[];
  readonly servoEnergyJ: number | null;
  readonly servoMechanicalEnergyJ: number | null;
  readonly peakHingeMomentNm: number | null;
  readonly servoStallTimeS: number | null;
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item)) : [];

function peakOf(series: readonly number[], final: number): number {
  return series.reduce((peak, value) => (Math.abs(value) > Math.abs(peak) ? value : peak), final);
}

/** Tilting rotors of a run (those with `finalTiltDeg`), in the run's order. */
export function parseTiltRotors(data: Record<string, unknown>): TiltRotorResult[] {
  const metrics = record(data['rotors']);
  const seriesOf = record(record(data['series'])['rotors']);
  return Object.entries(metrics).flatMap(([rotorId, value]) => {
    const rotor = record(value);
    const finalDeg = finite(rotor['finalTiltDeg']);
    if (finalDeg === null) return [];
    const series = numbers(record(seriesOf[rotorId])['tiltDeg']);
    return [
      {
        rotorId,
        finalDeg,
        peakDeg: series.length === 0 ? null : peakOf(series, finalDeg),
        series,
        servoEnergyJ: finite(rotor['servoEnergyJ']),
        servoMechanicalEnergyJ: finite(rotor['servoMechanicalEnergyJ']),
        peakHingeMomentNm: finite(rotor['peakHingeMomentNm']),
        servoStallTimeS: finite(rotor['servoStallTime']),
      },
    ];
  });
}

/** Controller updates that flew the θ = 0 mixer because the tilt left no authority (0 when none). */
export function parseMixerFallbackTicks(data: Record<string, unknown>): number {
  return finite(record(data['control'])['mixerFallbackTicks']) ?? 0;
}

export const isTiltWarning = (warning: string): boolean =>
  warning.startsWith('FLT_TILT_SERVO_SATURATED') || warning.startsWith('FLT_MIXER_TILT_FALLBACK');
