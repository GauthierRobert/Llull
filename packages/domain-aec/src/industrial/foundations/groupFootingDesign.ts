/**
 * Pad design under a column group (S3P-STR-17): bearing with the resultant eccentricity and the kern, then the mat of the existing pad design (EN 1992-1-1 flexure,
 * one-way shear, punching) and the punching of every column on its own control perimeter. Pure; lengths mm, loads kN, pressures kPa.
 */

import {
  BAR_DIAMETERS_MM,
  COVER_MM,
  MAX_PLAN_MM,
  MAX_THICKNESS_MM,
  MIN_THICKNESS_MM,
  PLAN_STEP_MM,
  THICKNESS_STEP_MM,
  V_RD_MAX,
} from './footingModel';
import { concreteShear, designMat } from './footingMat';
import { maxOf, minOf } from '@lib/arrayExtrema';

/** Reinforced concrete unit weight of the pad, kN/m3 (EN 1991-1-1 table A.1). */
export const PAD_UNIT_WEIGHT = 25;

export interface GroupColumn {
  readonly id: string;
  readonly mark: string;
  /** Position relative to the pad centre, mm. */
  readonly x: number;
  readonly y: number;
  /** Footprint, mm. */
  readonly faceX: number;
  readonly faceY: number;
  /** Factored (1.35 G + 1.5 Q) and characteristic (G + Q) axial force at the column foot, kN. */
  readonly ultimate: number;
  readonly service: number;
}

export interface PadPlan {
  readonly width: number;
  readonly length: number;
  readonly thickness: number;
}

export interface BearingResult {
  readonly normal: number;
  /** Resultant eccentricity from the pad centre, mm. */
  readonly ex: number;
  readonly ey: number;
  /** e_x / B + e_y / L <= 1/6: the whole base is in compression (the resultant is inside the kern). */
  readonly withinKern: boolean;
  readonly qMax: number;
  readonly qMin: number;
  readonly method: 'kern' | 'effective area';
}

/**
 * Service bearing pressure under the column loads and the pad weight.
 * Inside the kern (e_x/B + e_y/L <= 1/6): linear pressure q = N/(BL) (1 +- 6 e_x/B +- 6 e_y/L) (Navier, rigid pad on elastic soil); outside it the effective area
 * B' = B - 2 e_x, L' = L - 2 e_y carries N uniformly (Meyerhof; EN 1997-1 Annex D.3 for the resistance side). qMax is infinite when the effective area vanishes.
 */
export function bearingOf(columns: ReadonlyArray<GroupColumn>, plan: PadPlan): BearingResult {
  const weight = (PAD_UNIT_WEIGHT * plan.width * plan.length * plan.thickness) / 1e9;
  const normal = columns.reduce((sum, column) => sum + column.service, 0) + weight;
  const ex = columns.reduce((sum, column) => sum + column.service * column.x, 0) / normal;
  const ey = columns.reduce((sum, column) => sum + column.service * column.y, 0) / normal;
  const area = (plan.width * plan.length) / 1e6;
  const [fx, fy] = [Math.abs(ex) / plan.width, Math.abs(ey) / plan.length];
  if (fx + fy <= 1 / 6) {
    const mean = normal / area;
    return { normal, ex, ey, withinKern: true, qMax: mean * (1 + 6 * fx + 6 * fy), qMin: mean * (1 - 6 * fx - 6 * fy), method: 'kern' };
  }
  const [effectiveB, effectiveL] = [plan.width - 2 * Math.abs(ex), plan.length - 2 * Math.abs(ey)];
  const qMax = effectiveB > 0 && effectiveL > 0 ? normal / ((effectiveB * effectiveL) / 1e6) : Number.POSITIVE_INFINITY;
  return { normal, ex, ey, withinKern: false, qMax, qMin: 0, method: 'effective area' };
}

const bounds = (columns: ReadonlyArray<GroupColumn>, pick: (column: GroupColumn) => [number, number]): number => {
  const edges = columns.flatMap(pick);
  return maxOf(edges) - minOf(edges);
};

export interface MatResult {
  readonly diameter: number;
  readonly spacing: number;
  readonly asRequired: number;
  readonly asProvided: number;
  readonly shear: number;
  /** Group punching (the column group as one stiff column) and the worst single column. */
  readonly groupPunching: number;
  readonly columnPunching: number;
  readonly worstColumn: string;
  readonly combination: string;
}

/**
 * The mat of the pad under the factored column loads: the existing pad design (designMat) on the equivalent stiff column = the bounding box of the column footprints
 * carrying the total factored load and its eccentricity moment (about the axis with the larger eccentricity), then every column's own punching at 2d from its face with the
 * mean ULS pressure deducted. Beta is 1.15 when the control perimeter stays inside the pad, else 1.5 (EN 1992-1-1 6.4.3).
 * Not designed: bending between the columns of a combined pad (hogging between them needs a strap beam or top steel) and column base moments.
 */
export function matOf(columns: ReadonlyArray<GroupColumn>, plan: PadPlan): MatResult | null {
  const total = columns.reduce((sum, column) => sum + column.ultimate, 0);
  const ex = columns.reduce((sum, column) => sum + column.ultimate * column.x, 0) / total;
  const ey = columns.reduce((sum, column) => sum + column.ultimate * column.y, 0) / total;
  const alongX = Math.abs(ex) >= Math.abs(ey);
  const faces = [
    bounds(columns, (c) => [c.x - c.faceX / 2, c.x + c.faceX / 2]),
    bounds(columns, (c) => [c.y - c.faceY / 2, c.y + c.faceY / 2]),
  ];
  const [faceAlong, faceAcross] = alongX ? [faces[0], faces[1]] : [faces[1], faces[0]];
  const geometry = {
    widthMm: alongX ? plan.width : plan.length,
    lengthMm: alongX ? plan.length : plan.width,
    thicknessMm: plan.thickness,
    faceXmm: faceAlong as number,
    faceYmm: faceAcross as number,
    leverM: 0,
  };
  const eccentricity = Math.abs(alongX ? ex : ey) / 1000;
  const mat = designMat(geometry, [{ combination: 'ULS 1.35G + 1.5Q', normal: total, moment: total * eccentricity }]);
  const chosen = mat.chosen;
  if (chosen === null) return null;
  const effective = plan.thickness - COVER_MM - chosen.diameter;
  const { stress } = concreteShear(chosen.asProvided, effective);
  const pressure = total / ((plan.width * plan.length) / 1e6);
  let [worst, worstColumn] = [0, ''];
  for (const column of columns) {
    const reach = 2 * effective;
    const inside =
      Math.abs(column.x) + column.faceX / 2 + reach <= plan.width / 2 && Math.abs(column.y) + column.faceY / 2 + reach <= plan.length / 2;
    const area = Math.min(
      (column.faceX * column.faceY + 2 * reach * (column.faceX + column.faceY) + Math.PI * reach ** 2) / 1e6,
      (plan.width * plan.length) / 1e6,
    );
    const perimeter = 2 * (column.faceX + column.faceY) + 2 * Math.PI * reach;
    const beta = inside ? 1.15 : 1.5;
    const reduced = Math.max(0, column.ultimate - pressure * area);
    const utilisation = Math.max(
      (beta * reduced * 1000) / (perimeter * effective) / stress,
      (beta * column.ultimate * 1000) / (2 * (column.faceX + column.faceY) * effective) / V_RD_MAX,
    );
    if (utilisation > worst) [worst, worstColumn] = [utilisation, column.mark];
  }
  return {
    diameter: chosen.diameter,
    spacing: chosen.spacing,
    asRequired: chosen.asRequired,
    asProvided: chosen.asProvided,
    shear: chosen.shear,
    groupPunching: chosen.punching,
    columnPunching: worst,
    worstColumn,
    combination: chosen.combination,
  };
}

export interface GroupDesign {
  readonly status: 'ok' | 'designed' | 'failed';
  readonly plan: PadPlan;
  readonly bearing: BearingResult;
  readonly mat: MatResult | null;
  readonly note: string;
}

const passes = (
  columns: ReadonlyArray<GroupColumn>,
  plan: PadPlan,
  allowable: number,
): { bearing: BearingResult; mat: MatResult | null; ok: boolean } => {
  const bearing = bearingOf(columns, plan);
  if (!(bearing.qMax <= allowable)) return { bearing, mat: null, ok: false };
  const mat = matOf(columns, plan);
  return { bearing, mat, ok: mat !== null && mat.shear <= 1 && mat.groupPunching <= 1 && mat.columnPunching <= 1 };
};

/**
 * Smallest-volume pad that passes bearing (q_max <= allowable) and the mat, growing the current plan in `PLAN_STEP_MM` steps (a combined pad grows its edge, a single pad both sides)
 * and trying thicknesses from MIN_THICKNESS_MM; the current pad is kept when it passes. `columns` are positioned relative to the CURRENT pad centre: a combined pad keeps its centre
 * (it is re-derived from the columns), a single pad is concentric.
 * @failure no size within MAX_PLAN_MM x MAX_THICKNESS_MM passes -> status 'failed' with the closest (largest) trial
 */
export function designGroupPad(columns: ReadonlyArray<GroupColumn>, current: PadPlan, allowable: number, perSide: 1 | 2): GroupDesign {
  const now = passes(columns, current, allowable);
  if (now.ok) return { status: 'ok', plan: current, bearing: now.bearing, mat: now.mat, note: '' };
  let best: { plan: PadPlan; volume: number; result: ReturnType<typeof passes> } | null = null;
  for (let grow = 0; ; grow++) {
    const [width, length] = [current.width + perSide * PLAN_STEP_MM * grow, current.length + perSide * PLAN_STEP_MM * grow];
    if (width > MAX_PLAN_MM || length > MAX_PLAN_MM) break;
    if (best !== null && width * length * MIN_THICKNESS_MM >= best.volume) break;
    for (let thickness = MIN_THICKNESS_MM; thickness <= MAX_THICKNESS_MM; thickness += THICKNESS_STEP_MM) {
      const plan = { width, length, thickness };
      if (thickness - COVER_MM - (BAR_DIAMETERS_MM[0] as number) <= 0) continue;
      const result = passes(columns, plan, allowable);
      if (result.ok) {
        const volume = width * length * thickness;
        if (best === null || volume < best.volume) best = { plan, volume, result };
        break;
      }
    }
  }
  if (best !== null) return { status: 'designed', plan: best.plan, bearing: best.result.bearing, mat: best.result.mat, note: '' };
  const largest = {
    width: Math.min(MAX_PLAN_MM, current.width),
    length: Math.min(MAX_PLAN_MM, current.length),
    thickness: MAX_THICKNESS_MM,
  };
  const bearing = bearingOf(columns, largest);
  return {
    status: 'failed',
    plan: current,
    bearing,
    mat: null,
    note: `no pad within ${MAX_PLAN_MM} x ${MAX_PLAN_MM} x ${MAX_THICKNESS_MM} mm passes (q_max ${bearing.qMax.toFixed(0)} kPa at the largest)`,
  };
}
