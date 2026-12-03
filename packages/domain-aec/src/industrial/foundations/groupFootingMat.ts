/**
 * Mat of a pad under a column group (EN 1992-1-1, C25/30 B500): the pad design of design_footings on the column group as one stiff column (cantilevers beyond it, one-way
 * shear, punching), the strip between and beyond the columns as a beam on the ULS soil pressure (sagging bottom steel, hogging top steel, shear at d from the faces) and the punching of
 * every column on its own control perimeter clipped to the pad. Pure; lengths mm, loads kN.
 */

import { COVER_MM, FCTM, FYK, V_RD_MAX, PUNCHING_STEPS, BAR_DIAMETERS_MM, SPACINGS_MM } from './footingModel';
import { concreteShear, designMat, flexuralArea } from './footingMat';
import { maxOf, minOf } from '@lib/arrayExtrema';
import type { BarLayer, BeamResult, GroupColumn, MatResult, PadPlan } from './groupFootingTypes';

const area = (diameter: number, spacing: number): number => (Math.PI * diameter ** 2 * 1000) / (4 * spacing);

/** Bar layers from the lightest up (EN 1992-1-1 minimum / maximum bar sizes and spacings of the pad design). */
const LAYERS: ReadonlyArray<BarLayer> = BAR_DIAMETERS_MM.flatMap((diameter) =>
  SPACINGS_MM.map((spacing) => ({ diameter, spacing, asProvided: area(diameter, spacing) })),
).sort((a, b) => a.asProvided - b.asProvided || b.spacing - a.spacing);

const bounds = (columns: ReadonlyArray<GroupColumn>, pick: (column: GroupColumn) => [number, number]): number => {
  const edges = columns.flatMap(pick);
  return maxOf(edges) - minOf(edges);
};

/** Linear soil pressure along the strip, kN/m: N/L (1 + 12 e a / L^2) inside the middle third of the contact, a triangle of length 3 (L/2 - e) beyond; null when e > L/3. */
function pressureAlong(total: number, eccentricity: number, length: number): ((a: number) => number) | null {
  const e = Math.abs(eccentricity);
  if (e > length / 3 || !(total > 0)) return null;
  const sign = eccentricity < 0 ? -1 : 1;
  if (e <= length / 6) return (a) => (total / length) * (1 + (12 * eccentricity * a) / length);
  const contact = 3 * (length / 2 - e);
  const peak = (2 * total) / contact;
  return (a) => {
    const t = length / 2 - sign * a;
    return t >= 0 && t <= contact ? peak * (1 - t / contact) : 0;
  };
}

interface StripActions {
  readonly sagging: number;
  readonly hogging: number;
  /** Largest |V| at the critical sections (d from every column face), kN. */
  readonly shear: number;
}

/**
 * Bending moments and shears of the pad as a beam of length L along `axis` on the linear ULS soil pressure with the column loads as point loads (statics, 4000 steps; sagging positive = tension at the bottom).
 * Moments and shears are per metre of the other dimension. `effective` = d, mm. Null when the resultant leaves the middle third.
 */
function stripActions(columns: ReadonlyArray<GroupColumn>, plan: PadPlan, axis: 'x' | 'y', effective: number): StripActions | null {
  const [length, across] = axis === 'x' ? [plan.width, plan.length] : [plan.length, plan.width];
  const position = (column: GroupColumn): number => (axis === 'x' ? column.x : column.y);
  const face = (column: GroupColumn): number => (axis === 'x' ? column.faceX : column.faceY);
  const total = columns.reduce((sum, column) => sum + column.ultimate, 0);
  const eccentricity = columns.reduce((sum, column) => sum + column.ultimate * position(column), 0) / total;
  const pressure = pressureAlong(total, eccentricity, length);
  if (pressure === null) return null;
  const steps = 4000;
  const ds = length / steps;
  const sorted = [...columns].sort((a, b) => position(a) - position(b));
  let [shear, moment, next] = [0, 0, 0];
  let [sagging, hogging] = [0, 0];
  const critical: Array<{ at: number; value: number }> = [];
  const wanted = columns.flatMap((column) => [
    position(column) - face(column) / 2 - effective,
    position(column) + face(column) / 2 + effective,
  ]);
  for (let step = 0; step < steps; step++) {
    const a0 = -length / 2 + step * ds;
    const a1 = a0 + ds;
    for (; next < sorted.length && position(sorted[next] as GroupColumn) < a1; next++) shear -= (sorted[next] as GroupColumn).ultimate;
    const load = ((pressure(a0) + pressure(a1)) / 2) * ds;
    shear += load;
    moment += (shear - load / 2) * (ds / 1000);
    sagging = Math.max(sagging, moment);
    hogging = Math.max(hogging, -moment);
    for (const at of wanted) if (at >= a0 && at < a1) critical.push({ at, value: Math.abs(shear) });
  }
  const perMetre = across / 1000;
  return {
    sagging: sagging / perMetre,
    hogging: hogging / perMetre,
    shear: critical.length === 0 ? 0 : maxOf(critical.map((entry) => entry.value)) / perMetre,
  };
}

/** The strip design: top / bottom layers for the sagging and hogging moments of `stripActions`, shear against vRd,c of the tension steel; null when a section cannot be reinforced. */
export function beamOf(columns: ReadonlyArray<GroupColumn>, plan: PadPlan, matBottom: BarLayer): BeamResult | null {
  if (columns.length < 2) return null;
  const spreadX = bounds(columns, (c) => [c.x, c.x]);
  const spreadY = bounds(columns, (c) => [c.y, c.y]);
  const axis = spreadX >= spreadY ? 'x' : 'y';
  const minimum = (d: number): number => ((0.26 * FCTM) / FYK) * 1000 * d;
  const dOf = (layer: BarLayer): number => plan.thickness - COVER_MM - layer.diameter;
  const probe = stripActions(columns, plan, axis, plan.thickness - COVER_MM - (BAR_DIAMETERS_MM[0] as number));
  if (probe === null) return null;
  const bottom = pickLayer(probe.sagging, matBottom.asProvided, plan.thickness, minimum);
  if (bottom === null) return null;
  const top = probe.hogging > 1e-6 ? pickLayer(probe.hogging, 0, plan.thickness, minimum) : null;
  if (probe.hogging > 1e-6 && top === null) return null;
  const effective = Math.min(dOf(bottom), top === null ? Number.POSITIVE_INFINITY : dOf(top));
  const actions = stripActions(columns, plan, axis, effective);
  if (actions === null) return null;
  const tension = Math.min(bottom.asProvided, top === null ? Number.POSITIVE_INFINITY : top.asProvided);
  const resistance = concreteShear(tension, effective).vRd;
  return {
    axis,
    sagging: actions.sagging,
    hogging: actions.hogging,
    shear: actions.shear,
    shearUtilisation: actions.shear / resistance,
    bottom,
    top,
  };
}

/** The lightest layer that carries `moment` (kN.m/m), at least `floor` mm2/m and the minimum steel; null when K exceeds the singly reinforced limit for every layer. */
function pickLayer(moment: number, floor: number, thickness: number, minimum: (d: number) => number): BarLayer | null {
  for (const layer of LAYERS) {
    const d = thickness - COVER_MM - layer.diameter;
    if (d <= 0) continue;
    const required = flexuralArea(moment, d);
    if (required === null) continue;
    if (layer.asProvided >= Math.max(required, floor, minimum(d))) return layer;
  }
  return null;
}

/** Punching of one column: perimeters at a in (0, 2d] clipped to the pad, deduction of the soil pressure over the clipped area (at most the column's share of the pad), enhancement 2d/a; EN 1992-1-1 6.4.2, 6.4.3, 6.4.4(2). */
function columnPunching(column: GroupColumn, plan: PadPlan, columns: number, pressure: number, effective: number, vRdc: number): number {
  const limits = {
    x0: -plan.width / 2 - column.x,
    x1: plan.width / 2 - column.x,
    y0: -plan.length / 2 - column.y,
    y1: plan.length / 2 - column.y,
  };
  const [hx, hy] = [column.faceX / 2, column.faceY / 2];
  const share = (plan.width * plan.length) / 1e6 / columns;
  let worst = (1.15 * column.ultimate * 1000) / (2 * (column.faceX + column.faceY) * effective) / V_RD_MAX;
  for (let index = 1; index <= PUNCHING_STEPS; index++) {
    const a = (2 * effective * index) / PUNCHING_STEPS;
    const free = { left: -hx - a >= limits.x0, right: hx + a <= limits.x1, bottom: -hy - a >= limits.y0, top: hy + a <= limits.y1 };
    const [x0, x1] = [free.left ? -hx - a : limits.x0, free.right ? hx + a : limits.x1];
    const [y0, y1] = [free.bottom ? -hy - a : limits.y0, free.top ? hy + a : limits.y1];
    const corners = [free.left && free.bottom, free.right && free.bottom, free.left && free.top, free.right && free.top].filter(
      Boolean,
    ).length;
    const clipped = [free.left, free.right, free.bottom, free.top].some((side) => !side);
    const controlled = ((x1 - x0) * (y1 - y0) - corners * a * a * (1 - Math.PI / 4)) / 1e6;
    const [xa, xb] = [free.left ? -hx : limits.x0, free.right ? hx : limits.x1];
    const [ya, yb] = [free.bottom ? -hy : limits.y0, free.top ? hy : limits.y1];
    const sides = (free.top ? 1 : 0) + (free.bottom ? 1 : 0);
    const flanks = (free.left ? 1 : 0) + (free.right ? 1 : 0);
    const perimeter = sides * (xb - xa) + flanks * (yb - ya) + (corners * Math.PI * a) / 2;
    if (!(perimeter > 0)) return Number.POSITIVE_INFINITY;
    const reduced = Math.max(0, column.ultimate - pressure * Math.min(controlled, share));
    const beta = clipped ? 1.5 : 1.15;
    worst = Math.max(worst, (((beta * reduced * 1000) / (perimeter * effective) / vRdc) * a) / (2 * effective));
  }
  return worst;
}

/**
 * The mat of the pad under the factored column loads. The cantilevers beyond the column group, one-way shear and group punching come from designMat on the equivalent stiff column (bounding
 * box of the footprints, total load, eccentricity moment); with two or more columns the strip between and beyond them is designed as a beam (`beamOf`) and the bottom steel is the larger of the two;
 * every column then punches on its own clipped control perimeters. Null when a section cannot be reinforced.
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
  const geometry = {
    widthMm: alongX ? plan.width : plan.length,
    lengthMm: alongX ? plan.length : plan.width,
    thicknessMm: plan.thickness,
    faceXmm: (alongX ? faces[0] : faces[1]) as number,
    faceYmm: (alongX ? faces[1] : faces[0]) as number,
    leverM: 0,
  };
  const cantilever = designMat(geometry, [
    { combination: 'ULS 1.35G + 1.5Q', normal: total, moment: (total * Math.abs(alongX ? ex : ey)) / 1000 },
  ]).chosen;
  if (cantilever === null) return null;
  const matBottom: BarLayer = { diameter: cantilever.diameter, spacing: cantilever.spacing, asProvided: cantilever.asProvided };
  const beam = beamOf(columns, plan, matBottom);
  if (columns.length >= 2 && beam === null) return null;
  const bottom = beam === null ? matBottom : beam.bottom;
  const effective = plan.thickness - COVER_MM - bottom.diameter;
  const { stress } = concreteShear(bottom.asProvided, effective);
  const pressure = total / ((plan.width * plan.length) / 1e6);
  let [worst, worstColumn] = [0, ''];
  for (const column of columns) {
    const utilisation = columnPunching(column, plan, columns.length, pressure, effective, stress);
    if (utilisation > worst) [worst, worstColumn] = [utilisation, column.mark];
  }
  return {
    diameter: bottom.diameter,
    spacing: bottom.spacing,
    asRequired: cantilever.asRequired,
    asProvided: bottom.asProvided,
    shear: beam === null ? cantilever.shear : Math.max(cantilever.shear, beam.shearUtilisation),
    groupPunching: cantilever.punching,
    columnPunching: worst,
    worstColumn,
    combination: cantilever.combination,
    beam,
  };
}
