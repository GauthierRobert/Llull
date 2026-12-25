/** Eigenvalue results of a modal / buckling case read from the results artifact (`.dat` tables): frequencies, mass participation, buckling factors. */

import type { AnalysisCase, FeResultsArtifact, UnitSystem } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { maxOf } from '@lib/arrayExtrema';
import { appendAll } from '@lib/appendAll';
import { sweepWhirl, WHIRL_TOLERANCES, type WhirlMode } from './spinWhirl';

interface ModalMode {
  readonly mode: number;
  readonly frequencyHz: number;
  /** Modal participation factor per global axis (CalculiX `.dat`), when the solver printed it. */
  readonly participation?: Vec3;
  /** Effective modal mass per axis, in the analysis mass unit, when printed. */
  readonly effectiveMass?: Vec3;
  /**
   * Effective modal mass over the TOTAL EFFECTIVE MASS table of ccx, per axis (0..1). That table is the mass of the whole model (ccx 2.21, measured:
   * the translational totals equal rho x V; the sum over the extracted modes is the separate TOTAL row of the effective-mass table).
   */
  readonly fractionOfModelMass?: Vec3;
}

export interface ModalReport {
  readonly kind: 'modal';
  readonly modes: readonly ModalMode[];
  readonly totalEffectiveMass: Vec3 | null;
  readonly massUnit: string;
  /** Modes with a frequency at or below the rigid-body threshold: the model is not fully restrained. */
  readonly rigidBodyModes: number;
  /** The rigid-body threshold of this report, Hz: every reader that skips rigid-body modes uses it, so the count and the skip agree. */
  readonly rigidBodyHz: number;
  /** Reader notes of the `.dat` (a mass table that was printed but could not be read). */
  readonly warnings: readonly string[];
  /** Spin sweep (14 FLL-D25): the frequencies of every step in step order, the unspun point (0 rpm) first; absent without a sweep or when the `.dat` holds another number of tables. */
  readonly spin?: readonly SpinPoint[];
  /** Gyroscopic sweep: the threshold of the whirl reading (llull default). */
  readonly whirlTolerances?: typeof WHIRL_TOLERANCES;
  /** Spin sweep (14 FLL-D27): MAC matrix between the mode shapes of adjacent steps, `spinMac[p][i][j]` = mode i at step p against mode j at step p + 1; absent when the stored results hold none or their size does not fit `spin`. */
  readonly spinMac?: readonly (readonly (readonly number[])[])[];
  /** Nodes the MAC was computed over, and per step (unspun first) the 0-based modes without nodal translation (beam torsion: not trackable); only with `spinMac`. */
  readonly spinMacNodes?: number;
  readonly spinShapeless?: readonly (readonly number[])[];
  /** Byte budget the deck gave the spun mode shapes (recorded with every sweep solve; also present when the shapes were skipped). */
  readonly spinMacBudgetBytes?: number;
}

interface SpinPoint {
  readonly rpm: number;
  /** Gyroscopic sweep (14 FLL-D34), swept speeds only: the CORIOLIS whirl modes of the speed, or `whirlProblem` (why there are none). */
  readonly whirl?: readonly WhirlMode[];
  readonly whirlProblem?: string;
  /** Natural frequencies at that speed, Hz, in solver (ascending) order: the n-th lowest, not tracked by mode shape. */
  readonly frequenciesHz: readonly number[];
}

export interface BucklingReport {
  readonly kind: 'buckling';
  /** Buckling load factors in solver order (multiples of the applied reference load). */
  readonly factors: readonly number[];
  /** Smallest positive factor: the load that buckles the structure is `criticalFactor` x the applied load. */
  readonly criticalFactor: number | null;
  readonly criticalMode: number | null;
  readonly negativeFactors: number;
  readonly nearZeroFactors: number;
  /**
   * What the factors multiply. With a preload (set_buckling_preload) CalculiX 2.21 scales the WHOLE load of the *BUCKLE step, preload + reference
   * (measured: the stress of the preceding *STATIC step is not a base state), so the preload is not held constant.
   */
  readonly factorsMultiply: 'reference' | 'preload_and_reference';
}

/** Extracted frequencies that all stay under this are rounding around 0 Hz (llull heuristic): a free part drifting. */
const ONLY_RIGID_BELOW_HZ = 0.1;
/** llull heuristics, not solver output: a mode below 1e-4 of the highest extracted frequency (or 1e-3 Hz) is a rigid-body mode. */
const RIGID_BODY_RELATIVE = 1e-4;
const RIGID_BODY_ABSOLUTE_HZ = 1e-3;
const rigidBodyThresholdHz = (highestHz: number): number => Math.max(RIGID_BODY_ABSOLUTE_HZ, RIGID_BODY_RELATIVE * highestHz);

/** The lowest frequency that is a vibration, not a rigid-body motion; undefined when every extracted mode is one. */
export function firstElasticFrequencyHz(frequenciesHz: readonly number[]): number | undefined {
  // A run that found nothing but rounding around 0 Hz has no scale to compare with.
  const highest = maxOf(frequenciesHz);
  if (!(highest > ONLY_RIGID_BELOW_HZ)) return undefined;
  const threshold = rigidBodyThresholdHz(highest);
  return frequenciesHz.filter((frequency) => frequency > threshold).sort((a, b) => a - b)[0];
}
/** A buckling factor below this magnitude is numerically zero (a singular or unloaded model), not a physical load level. */
const NEAR_ZERO_FACTOR = 1e-3;

const MASS_UNITS: Readonly<Record<UnitSystem, string>> = { 'N-mm-t-s': 'tonne', 'N-m-kg-s': 'kg', 'lbf-in-slinch-s': 'slinch' };

const tableOf = (results: FeResultsArtifact, title: string): readonly (readonly number[])[] =>
  results.dat?.tables.find((table) => table.title.startsWith(title))?.rows ?? [];

const perAxis = (value: (axis: number) => number): Vec3 => [value(0), value(1), value(2)];

const vector = (row: readonly number[] | undefined, from: number): Vec3 | undefined =>
  row === undefined || row.length < from + 3 ? undefined : [row[from] ?? 0, row[from + 1] ?? 0, row[from + 2] ?? 0];

/**
 * Eigenvalue report of a modal or buckling case; null for other types or when the `.dat` table is absent.
 * @invariant modal: modes in solver (ascending) order with the printed participation factors and effective masses matched by mode number;
 *   buckling: `criticalFactor` is the smallest factor above NEAR_ZERO_FACTOR
 */
export function eigenReport(analysis: AnalysisCase, results: FeResultsArtifact): ModalReport | BucklingReport | null {
  if (analysis.type === 'buckling') {
    const factors = tableOf(results, 'buckling factors').map((row) => row[1] ?? Number.NaN);
    if (factors.length === 0) return null;
    const positive = factors.map((factor, index) => ({ factor, mode: index + 1 })).filter((entry) => entry.factor > NEAR_ZERO_FACTOR);
    const critical = positive.reduce<(typeof positive)[number] | null>(
      (best, entry) => (best === null || entry.factor < best.factor ? entry : best),
      null,
    );
    return {
      kind: 'buckling',
      factors,
      criticalFactor: critical?.factor ?? null,
      criticalMode: critical?.mode ?? null,
      negativeFactors: factors.filter((factor) => factor < -NEAR_ZERO_FACTOR).length,
      nearZeroFactors: factors.filter((factor) => Math.abs(factor) <= NEAR_ZERO_FACTOR).length,
      factorsMultiply: analysis.preloadLoadCase === undefined ? 'reference' : 'preload_and_reference',
    };
  }
  if (analysis.type !== 'modal') return null;
  const eigenvalues = tableOf(results, 'eigenvalues');
  if (eigenvalues.length === 0) return null;
  const participation = new Map(tableOf(results, 'participation factors').map((row) => [row[0] ?? 0, vector(row, 1)]));
  const effective = new Map(tableOf(results, 'effective modal mass').map((row) => [row[0] ?? 0, vector(row, 1)]));
  const total = vector(tableOf(results, 'total effective mass')[0], 0) ?? null;
  const highest = maxOf(eigenvalues.map((row) => row[3] ?? 0));
  const threshold = rigidBodyThresholdHz(highest);
  const fraction = (mass: Vec3 | undefined): Vec3 | undefined =>
    mass === undefined || total === null
      ? undefined
      : perAxis((axis) => ((total[axis] ?? 0) > 0 ? (mass[axis] ?? 0) / (total[axis] ?? 1) : 0));
  const modes: ModalMode[] = eigenvalues.map((row) => {
    const mode = row[0] ?? 0;
    const factor = participation.get(mode);
    const mass = effective.get(mode);
    const share = fraction(mass);
    return {
      mode,
      frequencyHz: row[3] ?? Number.NaN,
      ...(factor !== undefined ? { participation: factor } : {}),
      ...(mass !== undefined ? { effectiveMass: mass } : {}),
      ...(share !== undefined ? { fractionOfModelMass: share } : {}),
    };
  });
  const spin = spinPoints(analysis, results);
  const spinMac = Array.isArray(spin) ? usableSpinMac(results, spin) : undefined;
  const shapeless = Array.isArray(spin) ? usableShapeless(results, spin) : undefined;
  const warnings = [...(results.dat?.warnings ?? []), ...(typeof spin === 'string' ? [spin] : [])];
  return {
    kind: 'modal',
    modes,
    totalEffectiveMass: total,
    massUnit: MASS_UNITS[analysis.unitSystem],
    rigidBodyModes: modes.filter((mode) => mode.frequencyHz <= threshold).length,
    rigidBodyHz: threshold,
    warnings,
    ...(Array.isArray(spin) ? { spin } : {}),
    ...(Array.isArray(spin) && analysis.spinSweep?.gyroscopic === true ? { whirlTolerances: WHIRL_TOLERANCES } : {}),
    ...(Array.isArray(spin) && results.spinMacBudgetBytes !== undefined ? { spinMacBudgetBytes: results.spinMacBudgetBytes } : {}),
    ...(spinMac !== undefined
      ? {
          spinMac,
          ...(results.spinMacNodes !== undefined ? { spinMacNodes: results.spinMacNodes } : {}),
          ...(shapeless !== undefined ? { spinShapeless: shapeless } : {}),
        }
      : {}),
  };
}

/** The stored shapeless-mode lists when there is one per step and every entry is an index of that step's modes; else undefined. */
function usableShapeless(results: FeResultsArtifact, spin: readonly SpinPoint[]): ModalReport['spinShapeless'] {
  const stored = results.spinShapeless;
  if (stored === undefined || stored.length !== spin.length) return undefined;
  const fits = stored.every((list, step) => {
    const modes = spin[step]?.frequenciesHz;
    return modes !== undefined && list.every((mode) => Number.isInteger(mode) && mode >= 0 && mode < modes.length);
  });
  return fits ? stored : undefined;
}

/** The stored MAC matrices when there is one per pair of adjacent steps, each sized by the frequencies of its two steps and finite; else undefined (no tracking, the sorted-line caution applies). */
function usableSpinMac(results: FeResultsArtifact, spin: readonly SpinPoint[]): ModalReport['spinMac'] {
  const stored = results.spinMac;
  if (stored === undefined || stored.length !== spin.length - 1) return undefined;
  const fits = stored.every(
    (matrix, pair) =>
      matrix.length === spin[pair]?.frequenciesHz.length &&
      matrix.every((row) => row.length === spin[pair + 1]?.frequenciesHz.length && row.every(Number.isFinite)),
  );
  return fits ? stored : undefined;
}

/** Eigenvalue tables of a spin sweep per step (unspun first), or a warning text when their number is not 1 + the swept speeds. */
function spinPoints(analysis: AnalysisCase, results: FeResultsArtifact): readonly SpinPoint[] | string | null {
  const sweep = analysis.spinSweep;
  if (sweep === undefined) return null;
  const tables = (results.dat?.tables ?? []).filter((table) => table.title.startsWith('eigenvalues'));
  if (tables.length !== sweep.rpm.length + 1)
    return `spin sweep: the .dat holds ${tables.length} eigenvalue table(s), the sweep needs ${sweep.rpm.length + 1} (unspun + ${sweep.rpm.length} speeds): re-solve`;
  const whirl = sweepWhirl(
    sweep.gyroscopic === true,
    sweep.rpm,
    results,
    tables.map((table) => table.rows),
  );
  return tables.map((table, index) => {
    const found = index === 0 ? undefined : whirl?.[index - 1];
    return {
      rpm: index === 0 ? 0 : (sweep.rpm[index - 1] ?? 0),
      frequenciesHz: table.rows.map((row) => row[3] ?? Number.NaN),
      ...(found === undefined ? {} : typeof found === 'string' ? { whirlProblem: found } : { whirl: found }),
    };
  });
}

/** One-sentence reading of a report for command summaries: rigid-body modes, mass participation, critical buckling load. */
export function eigenNote(report: ModalReport | BucklingReport): string {
  if (report.kind === 'buckling')
    return report.criticalFactor === null
      ? 'no positive buckling factor (the reference load does not buckle the model in this direction)'
      : `critical buckling load = ${Number(report.criticalFactor.toPrecision(6))} x ${report.factorsMultiply === 'reference' ? 'the applied load' : '(preload + reference): CalculiX scales the whole *BUCKLE step load, the preload is not held constant'} (mode ${report.criticalMode}); linear buckling, no imperfections`;
  const parts: string[] = [];
  if (report.rigidBodyModes > 0) parts.push(`${report.rigidBodyModes} rigid-body mode(s): the model is not fully restrained`);
  if (report.totalEffectiveMass !== null && report.modes.length > 0 && report.modes.every((mode) => mode.effectiveMass !== undefined)) {
    const shares = [0, 1, 2].map((axis) => report.modes.reduce((sum, mode) => sum + (mode.fractionOfModelMass?.[axis] ?? 0), 0));
    parts.push(
      `extracted modes carry x/y/z ${shares.map((share) => `${Math.round(share * 1000) / 10}%`).join(' / ')} of the model mass (ccx TOTAL EFFECTIVE MASS)`,
    );
  }
  appendAll(parts, report.warnings);
  return parts.join('; ');
}
