// Typed views of the read-only selection answers (compare_materials, material_chart_data, check_material_selection, substitute_material).
// Reshaping only: every number shown is a field of those commands; nothing is ranked, scored or converted here.

import { isRecord } from '@lib/isRecord';
import { pow } from '@lib/pow';

interface RankedRow {
  readonly material: string;
  readonly rank: number;
  readonly score: number;
  readonly values: readonly { readonly index: string; readonly value: number; readonly unit: string }[];
  readonly unverified: boolean;
}

interface ExcludedRow {
  readonly material: string;
  readonly code: string;
  readonly reason: string;
  readonly missing: readonly string[];
}

export interface RankingView {
  readonly ranked: readonly RankedRow[];
  readonly excluded: readonly ExcludedRow[];
  readonly failed: readonly ExcludedRow[];
  readonly pareto: readonly string[] | null;
  readonly unverified: boolean;
  readonly warnings: readonly string[];
}

const asArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const asString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const strings = (value: unknown): readonly string[] => asArray(value).filter((entry): entry is string => typeof entry === 'string');

function excludedRow(entry: unknown): ExcludedRow | null {
  if (!isRecord(entry) || typeof entry['material'] !== 'string') return null;
  const constraint = asString(entry['constraint']);
  const value = asNumber(entry['value']);
  const reason =
    constraint === ''
      ? asString(entry['reason'])
      : `fails ${constraint}${value === null ? '' : ` (${Number(value.toPrecision(4))} ${asString(entry['unit'])})`}`;
  return {
    material: entry['material'],
    code: asString(entry['code'], 'SEL_CONSTRAINT_FAILED'),
    reason,
    missing: strings(entry['missing']),
  };
}

function rankedRow(entry: unknown): RankedRow | null {
  if (!isRecord(entry) || typeof entry['material'] !== 'string') return null;
  const objectives = asArray(entry['objectives']).filter(isRecord);
  return {
    material: entry['material'],
    rank: asNumber(entry['rank']) ?? 0,
    score: asNumber(entry['score']) ?? 0,
    values: objectives.map((result) => ({
      index: asString(result['case']),
      value: asNumber(result['value']) ?? Number.NaN,
      unit: asString(result['unit']),
    })),
    unverified: objectives.some((result) => result['unverified'] === true),
  };
}

const present = <T>(value: T | null): value is T => value !== null;

/** `compare_materials` data, or null when the command refused (callers show its summary). */
export function parseRanking(data: unknown): RankingView | null {
  if (!isRecord(data) || !Array.isArray(data['ranked'])) return null;
  return {
    ranked: data['ranked'].map(rankedRow).filter(present),
    excluded: asArray(data['excluded']).map(excludedRow).filter(present),
    failed: asArray(data['failed']).map(excludedRow).filter(present),
    pareto: Array.isArray(data['pareto']) ? strings(data['pareto']) : null,
    unverified: data['unverified'] === true,
    warnings: asArray(data['warnings']).flatMap((entry) =>
      isRecord(entry) && typeof entry['message'] === 'string' ? [entry['message']] : [],
    ),
  };
}

interface ChartPoint {
  readonly material: string;
  readonly x: number;
  readonly y: number;
  readonly unverified: boolean;
}

interface ChartGuide {
  readonly case: string;
  readonly slope: number;
  readonly through: string | null;
  readonly line: readonly (readonly [number, number])[];
}

export interface ChartView {
  readonly points: readonly ChartPoint[];
  readonly excluded: readonly ExcludedRow[];
  readonly guides: readonly ChartGuide[];
  readonly xUnit: string;
  readonly yUnit: string;
}

const pair = (value: unknown): readonly [number, number] | null => {
  const x = Array.isArray(value) ? asNumber(value[0]) : null;
  const y = Array.isArray(value) ? asNumber(value[1]) : null;
  return x === null || y === null ? null : [x, y];
};

function chartPoint(entry: unknown): ChartPoint | null {
  const x = isRecord(entry) ? asNumber(entry['x']) : null;
  const y = isRecord(entry) ? asNumber(entry['y']) : null;
  if (!isRecord(entry) || typeof entry['material'] !== 'string' || x === null || y === null) return null;
  return {
    material: entry['material'],
    x,
    y,
    unverified: asArray(entry['inputs']).some((input) => isRecord(input) && input['unverified'] === true),
  };
}

function chartGuide(entry: unknown): ChartGuide | null {
  if (!isRecord(entry)) return null;
  const slope = asNumber(entry['slope']);
  if (slope === null) return null;
  return {
    case: asString(entry['case']),
    slope,
    through: typeof entry['through'] === 'string' ? entry['through'] : null,
    line: asArray(entry['line']).map(pair).filter(present),
  };
}

/** `material_chart_data` data, or null when the command refused. */
export function parseChart(data: unknown): ChartView | null {
  if (!isRecord(data) || !Array.isArray(data['points'])) return null;
  const axes = isRecord(data['axes']) ? data['axes'] : {};
  const unitOf = (axis: unknown): string => (isRecord(axis) ? asString(axis['unit']) : '');
  return {
    points: data['points'].map(chartPoint).filter(present),
    excluded: asArray(data['excluded']).map(excludedRow).filter(present),
    guides: asArray(data['guides']).map(chartGuide).filter(present),
    xUnit: unitOf(axes['x']),
    yUnit: unitOf(axes['y']),
  };
}

interface CheckItemView {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
}

export interface CheckView {
  readonly status: string;
  readonly items: readonly CheckItemView[];
}

export function parseCheck(data: unknown): CheckView | null {
  if (!isRecord(data) || typeof data['status'] !== 'string') return null;
  return {
    status: data['status'],
    items: asArray(data['items']).flatMap((entry) =>
      isRecord(entry)
        ? [{ code: asString(entry['code']), severity: asString(entry['severity']), message: asString(entry['message']) }]
        : [],
    ),
  };
}

export interface SubstituteView {
  readonly beforeG: number;
  readonly afterG: number;
  readonly massRatio: number;
  readonly massMethod: string;
  readonly stiffnessRatio: number | null;
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
  readonly marginsNeedResolve: boolean;
}

export function parseSubstitute(data: unknown): SubstituteView | null {
  if (!isRecord(data) || !isRecord(data['mass'])) return null;
  const mass = data['mass'];
  const beforeG = asNumber(mass['beforeG']);
  const afterG = asNumber(mass['afterG']);
  const ratio = asNumber(mass['ratio']);
  if (beforeG === null || afterG === null || ratio === null) return null;
  return {
    beforeG,
    afterG,
    massRatio: ratio,
    massMethod: asString(mass['method']),
    stiffnessRatio: isRecord(data['stiffness']) ? asNumber(data['stiffness']['ratio']) : null,
    unverified: data['unverified'] === true,
    unverifiedReasons: strings(data['unverifiedReasons']),
    marginsNeedResolve: isRecord(data['margins']) && data['margins']['code'] === 'SEL_MARGINS_NEED_RESOLVE',
  };
}

interface PlotPoint {
  readonly material: string;
  readonly unverified: boolean;
  readonly cx: number;
  readonly cy: number;
}

interface PlotGuide {
  readonly case: string;
  readonly through: string | null;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface AshbyPlot {
  readonly points: readonly PlotPoint[];
  readonly guides: readonly PlotGuide[];
  /** Decade ticks: value and its svg position. */
  readonly xTicks: readonly { readonly value: number; readonly at: number }[];
  readonly yTicks: readonly { readonly value: number; readonly at: number }[];
}

export interface PlotFrame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const decadeTicks = (low: number, high: number): number[] => {
  const ticks: number[] = [];
  for (let k = Math.floor(Math.log10(low)); k <= Math.ceil(Math.log10(high)); k++) ticks.push(pow(10, k));
  return ticks;
};

/** Log-log mapping of a chart to svg coordinates (presentation only). Non-positive values cannot sit on a log axis and are dropped. */
export function plotAshby(chart: ChartView, frame: PlotFrame): AshbyPlot {
  const positive = chart.points.filter((point) => point.x > 0 && point.y > 0);
  const guideEnds = chart.guides.flatMap((guide) => guide.line.filter(([x, y]) => x > 0 && y > 0));
  const xs = [...positive.map((p) => p.x), ...guideEnds.map(([x]) => x)];
  const ys = [...positive.map((p) => p.y), ...guideEnds.map(([, y]) => y)];
  if (xs.length === 0 || ys.length === 0) return { points: [], guides: [], xTicks: [], yTicks: [] };
  const span = (values: readonly number[]): readonly [number, number] => {
    const low = Math.log10(Math.min(...values));
    const high = Math.log10(Math.max(...values));
    const pad = high - low < 1e-9 ? 0.5 : (high - low) * 0.12;
    return [low - pad, high + pad];
  };
  const [xLow, xHigh] = span(xs);
  const [yLow, yHigh] = span(ys);
  const toX = (x: number): number => frame.left + ((Math.log10(x) - xLow) / (xHigh - xLow)) * (frame.width - frame.left - frame.right);
  const toY = (y: number): number =>
    frame.height - frame.bottom - ((Math.log10(y) - yLow) / (yHigh - yLow)) * (frame.height - frame.top - frame.bottom);
  const inRange = (value: number, low: number, high: number): boolean => Math.log10(value) >= low && Math.log10(value) <= high;
  return {
    points: positive.map((point) => ({ material: point.material, unverified: point.unverified, cx: toX(point.x), cy: toY(point.y) })),
    guides: chart.guides.flatMap((guide) => {
      const [a, b] = guide.line.filter(([x, y]) => x > 0 && y > 0);
      return a === undefined || b === undefined
        ? []
        : [{ case: guide.case, through: guide.through, x1: toX(a[0]), y1: toY(a[1]), x2: toX(b[0]), y2: toY(b[1]) }];
    }),
    xTicks: decadeTicks(pow(10, xLow), pow(10, xHigh))
      .filter((v) => inRange(v, xLow, xHigh))
      .map((value) => ({ value, at: toX(value) })),
    yTicks: decadeTicks(pow(10, yLow), pow(10, yHigh))
      .filter((v) => inRange(v, yLow, yHigh))
      .map((value) => ({ value, at: toY(value) })),
  };
}
