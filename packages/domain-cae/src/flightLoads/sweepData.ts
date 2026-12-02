/** The spin sweep inside check_rotor_resonance (14 FLL-D25): mode lines from the stored per-step tables, which rotors the sweep drives, tracking cautions, report fields. */

import type { AnalysisCase } from '@core/model/analysis';
import type { ExecutionContext } from '@core/commands/types';
import type { SpinSweep } from '@core/model/spinSweep';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { toMetres } from '@core/model/units';
import type { ModalReport } from '../results/eigenReport';
import type { ModeCurve } from './campbellSweep';
import { spinRemediation } from './spinCodes';
import { rotorSpinAxis } from './spinRotor';

/** llull heuristics, not engineering defaults (reported in data.sweep.tolerances): a rotor axis is parallel to the sweep axis within 1 degree (sin 1 deg), and its hub is on the axis line within this fraction of the rotor diameter. */
const PARALLEL_DEGREES = 1;
const PARALLEL_SINE = Math.sin((PARALLEL_DEGREES * Math.PI) / 180);
const ON_AXIS_OF_DIAMETER = 1e-3;
/** llull heuristic: the excitation ray lies between two adjacent sorted lines at both ends of a segment and their gap is at most this multiple of the excitation frequency at the closer end. */
const AMBIGUITY_GAP = 1;
/** Stored axis / point against the rotor record now: equal within this relative tolerance (the record is the same numbers unless edited). */
const SAME_RELATIVE = 1e-9;

export interface SweepWarning {
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
}

/** The thresholds of the sweep reading, reported with every swept result (AF-31: llull heuristics, not engineering defaults, no source standard). */
export interface SweepTolerances {
  readonly parallelDeg: number;
  readonly onAxis: { readonly value: number; readonly unit: string };
  readonly ambiguityGap: number;
  readonly defaulted: true;
  readonly source: string;
}

const SWEEP_TOLERANCES: SweepTolerances = {
  parallelDeg: PARALLEL_DEGREES,
  onAxis: { value: ON_AXIS_OF_DIAMETER, unit: 'rotor diameter (hub distance from the axis line)' },
  ambiguityGap: AMBIGUITY_GAP,
  defaulted: true,
  source: 'llull heuristic',
};

export interface DrivenRotors {
  readonly driven: ReadonlySet<string>;
  readonly notDriven: readonly { readonly rotorId: string; readonly reason: string }[];
  readonly warnings: readonly SweepWarning[];
  /** Rotor id -> why its rows cannot be trusted as swept (not driven by the sweep, or its record moved since): those rows are status unknown. */
  readonly cautions: ReadonlyMap<string, string>;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
const sameVector = (a: Vec3, b: Vec3): boolean =>
  a.every((component, index) => Math.abs(component - (b[index] ?? Number.NaN)) <= SAME_RELATIVE * Math.max(1, Math.abs(component)));

/**
 * Why rotor `read` is not on the sweep axis, or null when its axis is parallel and its hub on the line. The position tolerance is absolute, ON_AXIS_OF_DIAMETER x the rotor diameter
 * (converted to document units by `unitsPerMetre`), so a rounded point is accepted and a hub far from the line is not, whatever the distance along the axis.
 */
function offAxisReason(
  sweep: SpinSweep,
  read: { axis: Vec3; point: Vec3; diameterM: number | null },
  unitsPerMetre: number,
): string | null {
  const sine = norm(cross(sweep.axis, read.axis)) / (norm(sweep.axis) * norm(read.axis));
  if (!(sine <= PARALLEL_SINE)) return `its axis is not parallel to the sweep axis (within ${PARALLEL_DEGREES} degree)`;
  if (read.diameterM === null) return 'its record has no diameter to scale the on-axis tolerance';
  const tolerance = ON_AXIS_OF_DIAMETER * read.diameterM * unitsPerMetre;
  const distance = norm(cross(sub(read.point, sweep.point), sweep.axis)) / norm(sweep.axis);
  return distance <= tolerance
    ? null
    : `its hub is not on the sweep axis line (${Number(distance.toPrecision(4))} document units off, tolerance ${Number(tolerance.toPrecision(3))})`;
}

/**
 * Which of `rotorIds` the sweep drives. A sweep named for a rotor drives that rotor only and warns (FLL_SPIN_ROTOR_MOVED) when the rotor record no longer holds the axis and hub stored
 * with the sweep; a sweep by axis + point drives the rotors whose axis is parallel to it and whose hub lies on its line, the others stay FLL-D14 (unswept) and are listed.
 */
export function drivenRotors(
  doc: CadDocument,
  sweep: SpinSweep | undefined,
  rotorIds: readonly string[],
  ctx: ExecutionContext,
): DrivenRotors {
  if (sweep === undefined) return { driven: new Set(), notDriven: [], warnings: [], cautions: new Map() };
  const driven = new Set<string>();
  const notDriven: { rotorId: string; reason: string }[] = [];
  const warnings: SweepWarning[] = [];
  const cautions = new Map<string, string>();
  const unitsPerMetre = 1 / toMetres(doc, 1);
  if (sweep.rotorId !== undefined) {
    const read = rotorSpinAxis(doc, sweep.rotorId, ctx);
    if (typeof read === 'string' || !sameVector(read.axis, sweep.axis) || !sameVector(read.point, sweep.point))
      warnings.push({
        code: 'FLL_SPIN_ROTOR_MOVED',
        message: `rotor '${sweep.rotorId}' no longer has the axis and hub the sweep was set with (${typeof read === 'string' ? read : 'edited'}): the solved frequencies belong to the stored axis [${sweep.axis.join(', ')}] through [${sweep.point.join(', ')}]`,
        remediation: spinRemediation('FLL_SPIN_ROTOR_MOVED'),
      });
    if (warnings[0] !== undefined) cautions.set(sweep.rotorId, `${warnings[0].code}: ${warnings[0].message}`);
  }
  for (const rotorId of rotorIds) {
    if (sweep.rotorId !== undefined) {
      if (rotorId === sweep.rotorId) driven.add(rotorId);
      else notDriven.push({ rotorId, reason: `the sweep is for rotor '${sweep.rotorId}'` });
      continue;
    }
    const read = rotorSpinAxis(doc, rotorId, ctx);
    const reason = typeof read === 'string' ? read : offAxisReason(sweep, read, unitsPerMetre);
    if (reason === null) driven.add(rotorId);
    else notDriven.push({ rotorId, reason });
  }
  for (const { rotorId, reason } of notDriven)
    cautions.set(rotorId, `rotor '${rotorId}' is not driven by the spin sweep (${reason}): its rows use the unswept frequencies`);
  return { driven, notDriven, warnings, cautions };
}

/**
 * Mode line of every kept mode (none without a sweep): the frequency of the mode at each step of the sweep (unspun first), by the mode's position in the unspun table.
 * @failure the case has a frequency band minimum (the spun tables may hold other modes), the stored results hold no sweep tables, or a mode has no finite frequency at some speed -> text
 */
export function modeCurves(analysis: AnalysisCase, eigen: ModalReport, modes: ModalReport['modes']): Map<number, ModeCurve> | string {
  const curves = new Map<number, ModeCurve>();
  if (analysis.spinSweep === undefined) return curves;
  if (analysis.frequencyRangeHz?.min !== undefined)
    return `its frequency band has a minimum (${analysis.frequencyRangeHz.min} Hz): a mode that stiffens across it enters the spun tables and shifts every later mode position`;
  const spin = eigen.spin;
  for (const mode of modes) {
    const position = eigen.modes.indexOf(mode);
    const hz = (spin ?? []).map((point) => point.frequenciesHz[position] ?? Number.NaN);
    if (spin === undefined || !hz.every(Number.isFinite))
      return `its stored results do not hold the frequencies of every speed for mode ${mode.mode}`;
    curves.set(mode.mode, { rpm: spin.map((point) => point.rpm), hz });
  }
  return curves;
}

/**
 * Modes whose sorted line may hide a crossing of harmonic `harmonic` inside a segment of the sweep within the band [low, high]. Let n_s and n_e be the number of sorted lines below the
 * excitation ray at the segment start and end (N lines in all). When 0 < n_s < N and 0 < n_e < N the ray runs through the cloud of lines at both ends, but the sorted lines change position
 * only through sorting: physical lines that swapped order inside the segment cross the ray unseen. Sorted lines min(n_s, n_e) .. max(n_s, n_e) + 1 (1-based) are flagged when the gap of the pair
 * that brackets the ray at either end (f_above - f_below) / e is at most AMBIGUITY_GAP (the closer end decides). Wider gaps stay unflagged by design (the threshold is reported in data.sweep.tolerances).
 * Counter-examples: tracked A 20 -> 60 Hz and B 32 -> 44 Hz cross the ray 25 -> 50 Hz at 2000 and 2308 rpm while the sorted lines 20 -> 44 and 32 -> 60 never change sign; with a third line C 24 -> 70
 * the sorted tables are [20, 24, 32] -> [44, 60, 70], the ray is between sorted lines 2 and 3 at the start and 1 and 2 at the end, and lines 1 .. 3 are flagged. Returns mode number -> reason.
 */
export function trackingCautions(eigen: ModalReport, harmonic: number, band: { low: number; high: number } | null): Map<number, string> {
  const cautions = new Map<number, string>();
  const spin = eigen.spin;
  if (spin === undefined || band === null) return cautions;
  const below = (hz: readonly number[], ray: number): number => hz.filter((value) => value < ray).length;
  const gapAt = (hz: readonly number[], ray: number, count: number): number =>
    ((hz[count] ?? Number.NaN) - (hz[count - 1] ?? Number.NaN)) / ray;
  for (let index = 0; index + 1 < spin.length; index += 1) {
    const [start, end] = [spin[index], spin[index + 1]];
    if (start === undefined || end === undefined || end.rpm <= band.low || start.rpm >= band.high) continue;
    const [rayStart, rayEnd] = [(harmonic * start.rpm) / 60, (harmonic * end.rpm) / 60];
    const [countStart, countEnd] = [below(start.frequenciesHz, rayStart), below(end.frequenciesHz, rayEnd)];
    const lines = Math.min(start.frequenciesHz.length, end.frequenciesHz.length);
    if (countStart === 0 || countEnd === 0 || countStart >= lines || countEnd >= lines) continue;
    if (Math.min(gapAt(start.frequenciesHz, rayStart, countStart), gapAt(end.frequenciesHz, rayEnd, countEnd)) > AMBIGUITY_GAP) continue;
    const [first, last] = [Math.min(countStart, countEnd), Math.max(countStart, countEnd) + 1];
    const reason = `the ${harmonic}P ray runs through the sorted modes ${first}..${last} on ${start.rpm}..${end.rpm} rpm (below ${countStart} of ${lines} sorted lines at the start, ${countEnd} at the end) and physical lines that swapped order there could cross it unseen (frequencies are sorted, not tracked by mode shape)`;
    for (let position = first; position <= last; position += 1) {
      const mode = eigen.modes[position - 1];
      if (mode !== undefined && !cautions.has(mode.mode)) cautions.set(mode.mode, reason);
    }
  }
  return cautions;
}

/** `data.note`, `data.sweep` and `data.warnings` of the report. */
export function sweepReport(
  sweep: SpinSweep | undefined,
  rotorIds: readonly string[],
  driven: DrivenRotors,
): {
  note: string;
  sweep: {
    rotorId: string | null;
    rpm: number[];
    drivenRotors: string[];
    notDriven: DrivenRotors['notDriven'];
    tolerances: SweepTolerances;
  } | null;
  warnings: readonly SweepWarning[];
} {
  if (sweep === undefined)
    return {
      note: 'modal frequencies are taken as constant with rpm (no centrifugal stiffening, no gyroscopic split); the margin is against the stored modal results only',
      sweep: null,
      warnings: [],
    };
  return {
    note: `mode lines are piecewise linear between the swept speeds 0, ${sweep.rpm.join(', ')} rpm (centrifugal stiffening, no gyroscopic split; the n-th lowest mode at each speed, NOT tracked by mode shape, so a row is unknown where a sorted pair may hide a crossing; never extrapolated beyond the last speed); rotors the sweep does not drive keep the unspun frequencies`,
    sweep: {
      rotorId: sweep.rotorId ?? null,
      rpm: [0, ...sweep.rpm],
      drivenRotors: rotorIds.filter((rotorId) => driven.driven.has(rotorId)),
      notDriven: driven.notDriven,
      tolerances: SWEEP_TOLERANCES,
    },
    warnings: driven.warnings,
  };
}
