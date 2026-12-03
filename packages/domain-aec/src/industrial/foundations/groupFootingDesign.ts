/**
 * Pad design under a column group (S3P-STR-17): bearing with the resultant eccentricity, then the mat (groupFootingMat.ts). Pure; lengths mm, loads kN, pressures kPa.
 */

import {
  COVER_MM,
  MAX_PLAN_MM,
  MAX_THICKNESS_MM,
  MIN_THICKNESS_MM,
  PLAN_STEP_MM,
  THICKNESS_STEP_MM,
  BAR_DIAMETERS_MM,
} from './footingModel';
import { matOf } from './groupFootingMat';
import type { BearingResult, GroupColumn, MatResult, PadPlan } from './groupFootingTypes';

export type { BearingResult, GroupColumn, MatResult, PadPlan } from './groupFootingTypes';

/** Reinforced concrete unit weight of the pad, kN/m3 (EN 1991-1-1 table A.1). */
export const PAD_UNIT_WEIGHT = 25;

/**
 * Service bearing pressure under the column loads and the pad weight, ONE model on both sides of the kern: the load N acts on the effective area B' = B - 2 e_x, L' = L - 2 e_y
 * (Meyerhof; EN 1997-1 Annex D.3), q = N / (B' L'): continuous in the eccentricity and equal to N / (BL) when concentric. Refused (qMax infinite) when an eccentricity exceeds a third of
 * its side (EN 1997-1 6.5.4) or there is no net compression. The linear minimum pressure is reported inside the kern (e_x/B + e_y/L <= 1/6) and 0 outside.
 */
export function bearingOf(columns: ReadonlyArray<GroupColumn>, plan: PadPlan): BearingResult {
  const weight = (PAD_UNIT_WEIGHT * plan.width * plan.length * plan.thickness) / 1e9;
  const normal = columns.reduce((sum, column) => sum + column.service, 0) + weight;
  const ex = columns.reduce((sum, column) => sum + column.service * column.x, 0) / normal;
  const ey = columns.reduce((sum, column) => sum + column.service * column.y, 0) / normal;
  const [fx, fy] = [Math.abs(ex) / plan.width, Math.abs(ey) / plan.length];
  const withinKern = fx + fy <= 1 / 6;
  const beyondThird = !(normal > 0) || fx > 1 / 3 || fy > 1 / 3;
  const area = (plan.width * plan.length) / 1e6;
  const effective = ((plan.width - 2 * Math.abs(ex)) * (plan.length - 2 * Math.abs(ey))) / 1e6;
  return {
    normal,
    ex,
    ey,
    withinKern,
    beyondThird,
    qMax: beyondThird || !(effective > 0) ? Number.POSITIVE_INFINITY : normal / effective,
    qMin: withinKern ? (normal / area) * (1 - 6 * fx - 6 * fy) : 0,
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
 * and trying thicknesses from the current one up (a pad is never reduced); the current pad is kept when it passes. `columns` are positioned relative to the CURRENT pad centre: a combined
 * pad keeps its centre (it is re-derived from the columns), a single pad is concentric.
 * @failure no size within MAX_PLAN_MM x MAX_THICKNESS_MM passes -> status 'failed' with the reason (eccentricity beyond a third, the strip or a section that cannot be reinforced, bearing)
 */
export function designGroupPad(columns: ReadonlyArray<GroupColumn>, current: PadPlan, allowable: number, perSide: 1 | 2): GroupDesign {
  const now = passes(columns, current, allowable);
  if (now.ok) return { status: 'ok', plan: current, bearing: now.bearing, mat: now.mat, note: '' };
  let best: { plan: PadPlan; volume: number; result: ReturnType<typeof passes> } | null = null;
  const first = Math.max(MIN_THICKNESS_MM, Math.ceil(current.thickness / THICKNESS_STEP_MM) * THICKNESS_STEP_MM);
  for (let grow = 0; ; grow++) {
    const [width, length] = [current.width + perSide * PLAN_STEP_MM * grow, current.length + perSide * PLAN_STEP_MM * grow];
    if (width > MAX_PLAN_MM || length > MAX_PLAN_MM) break;
    if (best !== null && width * length * first >= best.volume) break;
    for (let thickness = first; thickness <= MAX_THICKNESS_MM; thickness += THICKNESS_STEP_MM) {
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
    width: Math.max(current.width, Math.min(MAX_PLAN_MM, current.width + 20 * PLAN_STEP_MM)),
    length: Math.max(current.length, MAX_PLAN_MM),
    thickness: MAX_THICKNESS_MM,
  };
  const bearing = bearingOf(columns, current);
  const reason = bearing.beyondThird
    ? 'the load resultant is beyond a third of the pad side or there is no net compression (EN 1997-1 6.5.4)'
    : columns.length >= 2 && matOf(columns, largest) === null
      ? 'the strip between the columns cannot be reinforced (bending beyond the singly reinforced limit)'
      : `no pad within ${MAX_PLAN_MM} x ${MAX_PLAN_MM} x ${MAX_THICKNESS_MM} mm passes the bearing / mat checks`;
  return { status: 'failed', plan: current, bearing, mat: null, note: reason };
}
