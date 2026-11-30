// Readers of the query results the Drives panel shows (simulate_motion detail "drives", size_drive, check_motion_truth) and the series the
// charts draw. Pure and defensive: every field is checked, a malformed result reads as "absent", never throws.

import type { XySeries } from '@dynamics/index';
import type { Motor } from '@core/model/dynamics';
import type { DatasheetMotor } from '@core/model/drives';

interface DriveSeriesView {
  readonly times: readonly number[];
  readonly voltageV: readonly number[];
  readonly currentA: readonly number[];
  readonly shaftTorqueNm: readonly number[];
  readonly jointTorqueNm: readonly number[];
  readonly shaftSpeedRpm: readonly number[];
  readonly electricalPowerW: readonly number[];
  readonly windingC: readonly number[] | undefined;
}

interface DriveLimitsView {
  readonly continuousTorqueNm: number | undefined;
  readonly peakTorqueNm: number | undefined;
  readonly windingMaxC: number | undefined;
  readonly ambientC: number | undefined;
}

export interface DriveRunView {
  readonly id: string;
  readonly joint: string;
  readonly mode: string;
  readonly profile: string | null;
  readonly gearRatio: number;
  readonly peak: {
    readonly currentA: number;
    readonly voltageV: number;
    readonly jointTorqueNm: number;
    readonly shaftSpeedRpm: number;
    readonly electricalPowerW: number;
  };
  readonly final: { readonly currentA: number; readonly voltageV: number; readonly jointTorqueNm: number; readonly shaftSpeedRpm: number };
  readonly rms: { readonly currentA: number; readonly jointTorqueNm: number };
  readonly limitedSamples: number;
  readonly tracking: { readonly unit: string; readonly rmsError: number; readonly peakError: number } | null;
  readonly stepper: {
    readonly lostSteps: number;
    readonly peakLostSteps: number;
    readonly firstLostS: number | null;
    readonly peakLagDeg: number;
  } | null;
  readonly verified: boolean;
  readonly sourceGrade: string;
  readonly series: DriveSeriesView | null;
  readonly limits: DriveLimitsView | null;
}

type Rec = Readonly<Record<string, unknown>>;

const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (rec: Rec | undefined, key: string): number | undefined => {
  const value = rec?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};
const rec = (parent: Rec | undefined, key: string): Rec | undefined => {
  const value = parent?.[key];
  return isRec(value) ? value : undefined;
};
const numbers = (parent: Rec, key: string): readonly number[] | undefined => {
  const value = parent[key];
  return Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (value as number[]) : undefined;
};

function readSeries(source: Rec | undefined): DriveSeriesView | null {
  if (source === undefined) return null;
  const times = numbers(source, 'times');
  const voltageV = numbers(source, 'voltageV');
  const currentA = numbers(source, 'currentA');
  const shaftTorqueNm = numbers(source, 'shaftTorqueNm');
  const jointTorqueNm = numbers(source, 'jointTorqueNm');
  const shaftSpeedRpm = numbers(source, 'shaftSpeedRpm');
  const electricalPowerW = numbers(source, 'electricalPowerW');
  if (!times || !voltageV || !currentA || !shaftTorqueNm || !jointTorqueNm || !shaftSpeedRpm || !electricalPowerW) return null;
  return {
    times,
    voltageV,
    currentA,
    shaftTorqueNm,
    jointTorqueNm,
    shaftSpeedRpm,
    electricalPowerW,
    windingC: numbers(source, 'windingC'),
  };
}

function readLimits(source: Rec | undefined): DriveLimitsView | null {
  if (source === undefined) return null;
  return {
    continuousTorqueNm: num(source, 'continuousTorqueNm'),
    peakTorqueNm: num(source, 'peakTorqueNm'),
    windingMaxC: num(source, 'windingMaxC'),
    ambientC: num(source, 'ambientC'),
  };
}

function readOne(id: string, source: Rec): DriveRunView | null {
  const peak = rec(source, 'peak');
  const final = rec(source, 'final');
  const rms = rec(source, 'rms');
  const joint = source['joint'];
  const mode = source['mode'];
  if (peak === undefined || final === undefined || rms === undefined || typeof joint !== 'string' || typeof mode !== 'string') return null;
  const tracking = rec(source, 'tracking');
  const stepper = rec(source, 'stepper');
  const profile = source['profile'];
  return {
    id,
    joint,
    mode,
    profile: typeof profile === 'string' ? profile : null,
    gearRatio: num(source, 'gearRatio') ?? 1,
    peak: {
      currentA: num(peak, 'currentA') ?? 0,
      voltageV: num(peak, 'voltageV') ?? 0,
      jointTorqueNm: num(peak, 'jointTorqueNm') ?? 0,
      shaftSpeedRpm: num(peak, 'shaftSpeedRpm') ?? 0,
      electricalPowerW: num(peak, 'electricalPowerW') ?? 0,
    },
    final: {
      currentA: num(final, 'currentA') ?? 0,
      voltageV: num(final, 'voltageV') ?? 0,
      jointTorqueNm: num(final, 'jointTorqueNm') ?? 0,
      shaftSpeedRpm: num(final, 'shaftSpeedRpm') ?? 0,
    },
    rms: { currentA: num(rms, 'currentA') ?? 0, jointTorqueNm: num(rms, 'jointTorqueNm') ?? 0 },
    limitedSamples: num(source, 'limitedSamples') ?? 0,
    tracking:
      tracking === undefined
        ? null
        : {
            unit: typeof tracking['unit'] === 'string' ? tracking['unit'] : '',
            rmsError: num(tracking, 'rmsError') ?? 0,
            peakError: num(tracking, 'peakError') ?? 0,
          },
    stepper:
      stepper === undefined
        ? null
        : {
            lostSteps: num(stepper, 'lostSteps') ?? 0,
            peakLostSteps: num(stepper, 'peakLostSteps') ?? 0,
            firstLostS: num(stepper, 'firstLostS') ?? null,
            peakLagDeg: num(stepper, 'peakLagDeg') ?? 0,
          },
    verified: source['verified'] === true,
    sourceGrade: typeof source['sourceGrade'] === 'string' ? source['sourceGrade'] : '?',
    series: readSeries(rec(source, 'series')),
    limits: readLimits(rec(source, 'limits')),
  };
}

/** The per-motor `data.drives` of simulate_motion; null when the result carries none (a refusal, a model without datasheet motors). */
export function readDriveRuns(data: unknown): DriveRunView[] | null {
  const drives = isRec(data) ? rec(data, 'drives') : undefined;
  if (drives === undefined) return null;
  const runs = Object.entries(drives).flatMap(([id, value]) => {
    const run = isRec(value) ? readOne(id, value) : null;
    return run === null ? [] : [run];
  });
  return runs.length === 0 ? null : runs;
}

export function readWarnings(data: unknown): string[] {
  const warnings = isRec(data) ? data['warnings'] : undefined;
  return Array.isArray(warnings) ? warnings.filter((w): w is string => typeof w === 'string') : [];
}

export type TruthVerdict = 'trusted' | 'plausible' | 'not_trusted';

interface TruthItemView {
  readonly code: string;
  readonly status: string;
  readonly remediation: string;
  readonly note: string | null;
}

export interface TruthView {
  readonly verdict: TruthVerdict;
  readonly scope: string;
  readonly counts: Readonly<Record<'fail' | 'warn' | 'not_run' | 'pass' | 'info', number>>;
  /** Everything that is not pass / info, worst first. */
  readonly open: readonly TruthItemView[];
  readonly weakest: { readonly id: string; readonly grade: string } | null;
}

const STATUS_ORDER: readonly string[] = ['fail', 'warn', 'not_run'];

/** The `check_motion_truth` envelope as the badge needs it; null when `data` is not one (a refusal). */
export function readTruth(data: unknown): TruthView | null {
  if (!isRec(data)) return null;
  const verdict = data['verdict'];
  const items = data['items'];
  if ((verdict !== 'trusted' && verdict !== 'plausible' && verdict !== 'not_trusted') || !Array.isArray(items)) return null;
  const counts = { fail: 0, warn: 0, not_run: 0, pass: 0, info: 0 };
  const open: TruthItemView[] = [];
  for (const item of items as unknown[]) {
    if (!isRec(item) || typeof item['code'] !== 'string' || typeof item['status'] !== 'string') continue;
    const status = item['status'];
    if (status === 'fail' || status === 'warn' || status === 'not_run' || status === 'pass' || status === 'info') counts[status] += 1;
    if (STATUS_ORDER.includes(status))
      open.push({
        code: item['code'],
        status,
        remediation: typeof item['remediation'] === 'string' ? item['remediation'] : '',
        note: typeof item['note'] === 'string' ? item['note'] : null,
      });
  }
  open.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const provenance = data['provenance'];
  const first = Array.isArray(provenance) ? (provenance[0] as unknown) : undefined;
  const weakest =
    isRec(first) && typeof first['id'] === 'string' && typeof first['grade'] === 'string'
      ? { id: first['id'], grade: first['grade'] }
      : null;
  return { verdict, scope: typeof data['verdictScope'] === 'string' ? data['verdictScope'] : '', counts, open, weakest };
}

export interface SizingView {
  readonly motor: string;
  readonly verdict: 'ok' | 'marginal' | 'over';
  readonly limiting: { readonly factor: string; readonly margin: number } | null;
  readonly margins: readonly { readonly factor: string; readonly margin: number }[];
  readonly findings: readonly { readonly code: string; readonly status: string; readonly fix: string }[];
  readonly peakWindingC: number | null;
  /** Factors the sizing could not evaluate (no datasheet value / no demand). */
  readonly notEvaluated: readonly string[];
}

/** The `size_drive` data; null when `data` is not one. */
export function readSizing(data: unknown): SizingView | null {
  if (!isRec(data)) return null;
  const verdict = data['verdict'];
  const motor = data['motor'];
  if (typeof motor !== 'string' || (verdict !== 'ok' && verdict !== 'marginal' && verdict !== 'over')) return null;
  const marginRec = rec(data, 'margins');
  const margins = Object.entries(marginRec ?? {}).flatMap(([factor, value]) =>
    typeof value === 'number' ? [{ factor, margin: value }] : [],
  );
  const limiting = rec(data, 'limiting');
  const findings = (Array.isArray(data['findings']) ? (data['findings'] as unknown[]) : []).flatMap((entry) =>
    isRec(entry) && typeof entry['code'] === 'string'
      ? [{ code: entry['code'], status: String(entry['status'] ?? ''), fix: typeof entry['fix'] === 'string' ? entry['fix'] : '' }]
      : [],
  );
  const limitingFactor = limiting?.['factor'];
  const limitingMargin = num(limiting, 'margin');
  return {
    motor,
    verdict,
    limiting:
      typeof limitingFactor === 'string' && limitingMargin !== undefined ? { factor: limitingFactor, margin: limitingMargin } : null,
    margins,
    findings,
    peakWindingC: num(rec(data, 'thermal'), 'peakWindingC') ?? null,
    notEvaluated: Array.isArray(data['notEvaluated'])
      ? (data['notEvaluated'] as unknown[]).filter((e): e is string => typeof e === 'string')
      : [],
  };
}

export interface XyLine {
  readonly id: string;
  readonly label: string;
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  readonly style: 'dots' | 'line';
}

/**
 * Torque-speed chart of one motor on its SHAFT, magnitudes (the axes of plot_simulation): the operating points of the run and the limit lines
 * of its kind (`torqueSpeedEnvelope`: dc line + peak / continuous, pmsm envelope, stepper pull-out, induction torque-slip).
 */
export function torqueSpeedLines(run: DriveRunView, envelope: readonly XySeries[]): XyLine[] {
  const series = run.series;
  if (series === null) return [];
  return [
    {
      id: 'points',
      label: 'operating points',
      xs: series.shaftSpeedRpm.map(Math.abs),
      ys: series.shaftTorqueNm.map(Math.abs),
      style: 'dots',
    },
    ...envelope.map((line, index) => ({
      id: `limit-${index}`,
      label: `${line.label} (datasheet limits)`,
      xs: line.xs,
      ys: line.ys,
      style: line.style,
    })),
  ];
}

/** The motor as a datasheet motor (the kinds that take a drive), or undefined. */
export const asDatasheetMotor = (motor: Motor | undefined): DatasheetMotor | undefined =>
  motor !== undefined && (motor.kind === 'dc' || motor.kind === 'pmsm' || motor.kind === 'stepper' || motor.kind === 'induction')
    ? motor
    : undefined;
