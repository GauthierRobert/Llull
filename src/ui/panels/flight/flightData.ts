// What the Flight panel reads from `run_flight` (detail "poses") and `flight_report`: typed views of the answer, nothing computed here
// but unit-free reshaping. Every number shown is a field of those read-only commands.

import type { Vec3 } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import type { StatusTone } from '@ui/panels/PanelParts';
import { parseMixerFallbackTicks, parseTiltRotors, type TiltRotorResult } from './tiltData';

export type FlightVerdict = 'PASS' | 'MARGINAL' | 'FAIL';

interface FlightCheckView {
  readonly name: string;
  readonly value: number | null;
  readonly limit: number;
  readonly comparison: string;
  readonly status: string;
  readonly note: string;
}

export interface FlightReportView {
  readonly verdict: FlightVerdict;
  readonly checks: readonly FlightCheckView[];
  readonly limitsDefaulted: readonly string[];
}

/** One flown run: headline metrics, the per-sample series and the path of the vehicle in document units. */
export interface FlightRunView {
  readonly scenarioId: string;
  readonly vehicleId: string;
  readonly durationS: number;
  readonly samples: number;
  readonly massKg: number;
  readonly maxTiltDeg: number;
  readonly maxRateDegS: number;
  readonly finalPositionErrorM: number;
  readonly rmsPositionErrorM: number;
  readonly recoveryTimeS: number | null;
  readonly saturationFraction: number | null;
  readonly thrustToWeight: number | null;
  readonly meanShaftPowerW: number;
  readonly unverified: boolean;
  readonly warnings: readonly string[];
  readonly times: readonly number[];
  /** Offset of the centre of mass from its start, m, world axes. */
  readonly positionM: readonly Vec3[];
  readonly setpointM: readonly Vec3[];
  readonly tiltDeg: readonly number[];
  /** Rotors with a tilt servo: angle, servo energy, hinge moment, stall time. */
  readonly tiltRotors: readonly TiltRotorResult[];
  /** Controller updates that flew the θ = 0 mixer (FLT_MIXER_TILT_FALLBACK); 0 when none. */
  readonly mixerFallbackTicks: number;
  /** Absolute centre-of-mass path, document units (what the viewport draws). */
  readonly path: readonly Vec3[];
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const num = (value: unknown): number => finite(value) ?? 0;
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function vec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value;
  return typeof x === 'number' && typeof y === 'number' && typeof z === 'number' ? [x, y, z] : null;
}

/**
 * Points kept index-aligned with the samples: a malformed entry holds the last valid point (the first valid one before it), so a replay
 * cursor never lands on another instant. No valid point at all gives an empty list.
 */
function vec3List(value: unknown): Vec3[] {
  if (!Array.isArray(value)) return [];
  const parsed = value.map(vec3);
  const first = parsed.find((point) => point !== null);
  if (first === undefined || first === null) return [];
  let held: Vec3 = first;
  return parsed.map((point) => {
    held = point ?? held;
    return held;
  });
}

/** `list` when it has one point per sample time, else nothing to draw (a path out of step with the times would replay the wrong instants). */
const alignedTo = (times: readonly number[], list: Vec3[]): Vec3[] => (list.length === times.length ? list : []);

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number') : [];

/** The panel's view of a `run_flight` answer with detail "poses"; null for any other shape (a refusal has no data). */
export function parseFlightRun(data: unknown): FlightRunView | null {
  if (!isRecord(data) || typeof data['scenarioId'] !== 'string') return null;
  const vehicle = record(data['vehicle']);
  const vehicleId = typeof vehicle['bodyId'] === 'string' ? vehicle['bodyId'] : '';
  const attitude = record(data['attitude']);
  const tracking = record(data['tracking']);
  const control = isRecord(data['control']) ? data['control'] : null;
  const series = record(data['series']);
  const poses = record(record(data['poses'])['bodies']);
  const times = numbers(series['times']);
  return {
    scenarioId: data['scenarioId'],
    vehicleId,
    durationS: num(data['durationS']),
    samples: num(data['samples']),
    massKg: num(vehicle['massKg']),
    maxTiltDeg: num(attitude['maxTiltDeg']),
    maxRateDegS: num(attitude['maxRateDegS']),
    finalPositionErrorM: num(tracking['finalPositionErrorM']),
    rmsPositionErrorM: num(tracking['rmsPositionErrorM']),
    recoveryTimeS: finite(data['recoveryTimeS']),
    saturationFraction: control === null ? null : finite(control['saturationFraction']),
    thrustToWeight: control === null ? null : finite(control['thrustToWeight']),
    meanShaftPowerW: num(record(data['power'])['meanShaftPowerW']),
    unverified: data['unverified'] === true,
    warnings: strings(data['warnings']),
    times,
    positionM: alignedTo(times, vec3List(series['positionM'])),
    setpointM: alignedTo(times, vec3List(series['setpointM'])),
    tiltDeg: numbers(series['tiltDeg']),
    tiltRotors: parseTiltRotors(data),
    mixerFallbackTicks: parseMixerFallbackTicks(data),
    path: alignedTo(times, vec3List(record(poses[vehicleId])['position'])),
  };
}

function parseCheck(value: unknown): FlightCheckView | null {
  if (!isRecord(value) || typeof value['name'] !== 'string' || typeof value['status'] !== 'string') return null;
  return {
    name: value['name'],
    value: finite(value['value']),
    limit: num(value['limit']),
    comparison: typeof value['comparison'] === 'string' ? value['comparison'] : '',
    status: value['status'],
    note: typeof value['note'] === 'string' ? value['note'] : '',
  };
}

export function parseFlightReport(data: unknown): FlightReportView | null {
  if (!isRecord(data)) return null;
  const verdict = data['verdict'];
  if (verdict !== 'PASS' && verdict !== 'MARGINAL' && verdict !== 'FAIL') return null;
  const checks = Array.isArray(data['checks']) ? data['checks'].flatMap((check) => parseCheck(check) ?? []) : [];
  return { verdict, checks, limitsDefaulted: strings(data['limitsDefaulted']) };
}

export const verdictTone = (verdict: FlightVerdict): StatusTone => (verdict === 'PASS' ? 'ok' : verdict === 'MARGINAL' ? 'warn' : 'bad');

export function checkTone(status: string): StatusTone {
  if (status === 'PASS') return 'ok';
  if (status === 'MARGINAL') return 'warn';
  return status === 'FAIL' ? 'bad' : 'info';
}

/** Check ids read as words: `final_position_error_m` -> "final position error m" is noisy, so the unit suffix is dropped. */
export function checkLabel(name: string): string {
  return name.replace(/_(m|s|deg|c)$/, '').replaceAll('_', ' ');
}

/** Index of the sample at or before `time` (the replay cursor), clamped to the series. */
export function sampleIndexAt(times: readonly number[], time: number): number {
  let index = 0;
  for (let i = 0; i < times.length; i += 1) {
    if ((times[i] ?? 0) <= time + 1e-9) index = i;
    else break;
  }
  return index;
}

/** Per-axis series of a Vec3 list ([x...], [y...], [z...]) for the charts. */
export function axisSeries(values: readonly Vec3[]): readonly [number[], number[], number[]] {
  return [values.map((v) => v[0]), values.map((v) => v[1]), values.map((v) => v[2])];
}
