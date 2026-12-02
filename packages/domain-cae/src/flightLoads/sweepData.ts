/** The spin sweep inside check_rotor_resonance (14 FLL-D25): mode lines from the stored per-step tables, which rotors the sweep drives, tracking cautions, report fields. */

import type { AnalysisCase } from '@core/model/analysis';
import type { ExecutionContext } from '@core/commands/types';
import type { SpinSweep } from '@core/model/spinSweep';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { ModalReport } from '../results/eigenReport';
import type { ModeCurve } from './campbellSweep';
import { spinRemediation } from './spinCodes';
import { rotorSpinAxis } from './spinRotor';

/** llull heuristic, not an engineering default: a rotor axis is parallel to the sweep axis within 1 degree (sin 1 deg), and its hub is on the axis line within 0.1 % of the hub-to-point distance. */
const PARALLEL_SINE = 0.01745;
const ON_AXIS_RELATIVE = 1e-3;
/** llull heuristic: the excitation ray lies between two adjacent sorted lines at both ends of a segment and their gap is at most this multiple of the excitation frequency at the closer end. */
const AMBIGUITY_GAP = 1;
/** Stored axis / point against the rotor record now: equal within this relative tolerance (the record is the same numbers unless edited). */
const SAME_RELATIVE = 1e-9;

export interface SweepWarning {
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
}

export interface DrivenRotors {
  readonly driven: ReadonlySet<string>;
  readonly notDriven: readonly { readonly rotorId: string; readonly reason: string }[];
  readonly warnings: readonly SweepWarning[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
const sameVector = (a: Vec3, b: Vec3): boolean =>
  a.every((component, index) => Math.abs(component - (b[index] ?? Number.NaN)) <= SAME_RELATIVE * Math.max(1, Math.abs(component)));

/** Why rotor `read` is not on the sweep axis, or null when its axis is parallel and its hub on the line. */
function offAxisReason(sweep: SpinSweep, read: { axis: Vec3; point: Vec3 }): string | null {
  const sine = norm(cross(sweep.axis, read.axis)) / (norm(sweep.axis) * norm(read.axis));
  if (!(sine <= PARALLEL_SINE)) return `its axis is not parallel to the sweep axis (within 1 degree)`;
  const offset = sub(read.point, sweep.point);
  const distance = norm(cross(offset, sweep.axis)) / norm(sweep.axis);
  return distance <= ON_AXIS_RELATIVE * norm(offset) + 1e-9
    ? null
    : `its hub is not on the sweep axis line (${Number(distance.toPrecision(4))} document units off)`;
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
  if (sweep === undefined) return { driven: new Set(), notDriven: [], warnings: [] };
  const driven = new Set<string>();
  const notDriven: { rotorId: string; reason: string }[] = [];
  const warnings: SweepWarning[] = [];
  if (sweep.rotorId !== undefined) {
    const read = rotorSpinAxis(doc, sweep.rotorId, ctx);
    if (typeof read === 'string' || !sameVector(read.axis, sweep.axis) || !sameVector(read.point, sweep.point))
      warnings.push({
        code: 'FLL_SPIN_ROTOR_MOVED',
        message: `rotor '${sweep.rotorId}' no longer has the axis and hub the sweep was set with (${typeof read === 'string' ? read : 'edited'}): the solved frequencies belong to the stored axis [${sweep.axis.join(', ')}] through [${sweep.point.join(', ')}]`,
        remediation: spinRemediation('FLL_SPIN_ROTOR_MOVED'),
      });
  }
  for (const rotorId of rotorIds) {
    if (sweep.rotorId !== undefined) {
      if (rotorId === sweep.rotorId) driven.add(rotorId);
      else notDriven.push({ rotorId, reason: `the sweep is for rotor '${sweep.rotorId}'` });
      continue;
    }
    const read = rotorSpinAxis(doc, rotorId, ctx);
    const reason = typeof read === 'string' ? read : offAxisReason(sweep, read);
    if (reason === null) driven.add(rotorId);
    else notDriven.push({ rotorId, reason });
  }
  return { driven, notDriven, warnings };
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
 * Modes whose sorted line may hide a crossing of harmonic `harmonic` inside a segment of the sweep within the band [low, high]: on a segment the excitation ray lies strictly between two
 * ADJACENT sorted lines at both ends (so the sorted lines show no sign change) and the gap of those lines is at most AMBIGUITY_GAP x the excitation frequency at the closer end. Frequencies of
 * the stored tables are sorted, not tracked by mode shape: if the physical lines swapped order inside the segment, one of them crosses the ray there (counter-example: tracked A 20 -> 60 Hz
 * and B 32 -> 44 Hz cross the ray 25 -> 50 Hz at 2000 and 2308 rpm while the sorted lines 20 -> 44 and 32 -> 60 never change sign). Returns mode number -> reason.
 */
export function trackingCautions(eigen: ModalReport, harmonic: number, band: { low: number; high: number } | null): Map<number, string> {
  const cautions = new Map<number, string>();
  const spin = eigen.spin;
  if (spin === undefined || band === null) return cautions;
  for (let index = 0; index + 1 < spin.length; index += 1) {
    const [start, end] = [spin[index], spin[index + 1]];
    if (start === undefined || end === undefined || end.rpm <= band.low || start.rpm >= band.high) continue;
    const [rayStart, rayEnd] = [(harmonic * start.rpm) / 60, (harmonic * end.rpm) / 60];
    for (let position = 0; position + 1 < Math.min(start.frequenciesHz.length, end.frequenciesHz.length); position += 1) {
      const [loA, hiA] = [start.frequenciesHz[position] ?? Number.NaN, start.frequenciesHz[position + 1] ?? Number.NaN];
      const [loB, hiB] = [end.frequenciesHz[position] ?? Number.NaN, end.frequenciesHz[position + 1] ?? Number.NaN];
      const between = loA < rayStart && rayStart < hiA && loB < rayEnd && rayEnd < hiB;
      if (!between || Math.min((hiA - loA) / rayStart, (hiB - loB) / rayEnd) > AMBIGUITY_GAP) continue;
      const reason = `sorted modes ${position + 1} and ${position + 2} bracket the ${harmonic}P ray at both ends of ${start.rpm}..${end.rpm} rpm and may have swapped inside it (frequencies are sorted, not tracked by mode shape): a crossing there would not show`;
      for (const mode of [eigen.modes[position], eigen.modes[position + 1]])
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
  sweep: { rotorId: string | null; rpm: number[]; drivenRotors: string[]; notDriven: DrivenRotors['notDriven'] } | null;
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
    },
    warnings: driven.warnings,
  };
}
