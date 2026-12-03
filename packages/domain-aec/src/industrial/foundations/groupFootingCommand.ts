/** design_group_footings: load take-down and design of the pads under non-portal columns, single or combined (S3P-STR-17). */

import type { CadDocument } from '@core/model/types';
import type { BuildingModel, FootingElement } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { fromMm } from '@core/model/units';
import { noop } from '@core/commands/noop';
import { isNonNegativeNumber, isPositiveNumber } from '@lib/isFiniteNumber';
import { unknownLevelFailure } from '../../building/levelLookup';
import { elementAffected, getBuilding, withElement } from '../../building/model';
import { regenerateBuilding } from '../../building/evaluate/evaluateElements';
import { unitsToMm } from '../../shared/numeric';
import { briefList } from '../../shared/briefList';
import { analyseSteelStructure } from '../steelDesign/steelStructureAnalysis';
import { resolveFrameLoads } from '../frames/frameLoadParams';
import { baseReactions } from '../frames/frameModelSolve';
import { COVER_MM } from './footingModel';
import { columnsAt, groupPlan } from './footingGroup';
import { designGroupPad, type GroupColumn, type GroupDesign, type PadPlan } from './groupFootingDesign';

const DEFAULT_SOIL_BEARING_KPA = 150;

export interface GroupFootingRow {
  readonly id: string;
  readonly mark: string;
  readonly kind: 'combined' | 'single';
  readonly status: 'ok' | 'designed' | 'failed' | 'skipped';
  readonly columns: ReadonlyArray<{ id: string; mark: string; ultimateKn: number; serviceKn: number }>;
  readonly sizeBefore: readonly [number, number, number];
  readonly sizeAfter: readonly [number, number, number];
  readonly eccentricityMm: readonly [number, number];
  readonly withinKern: boolean | null;
  readonly bearingKpa: number | null;
  readonly allowableKpa: number;
  readonly bar: string | null;
  readonly shear: number | null;
  readonly groupPunching: number | null;
  readonly columnPunching: number | null;
  readonly note: string;
}

const planOf = (doc: CadDocument, footing: FootingElement): PadPlan => {
  const mm = unitsToMm(doc);
  return { width: mm(footing.width), length: mm(footing.length), thickness: mm(footing.thickness) };
};

/** The carried columns of a footing with their take-down loads, or the reason there are none. */
function columnsOfFooting(
  doc: CadDocument,
  building: BuildingModel,
  footing: FootingElement,
  segments: ReadonlyMap<string, ReadonlyArray<{ axial: number; serviceAxial: number }>>,
): { columns: GroupColumn[] } | { reason: string } {
  const mm = unitsToMm(doc);
  const millimetre = fromMm(doc, 1);
  const carried =
    footing.combined === undefined
      ? columnsAt(building, footing.levelId, footing.location, fromMm(doc, 10), millimetre).map((column) => column.id)
      : footing.combined.columnIds;
  const plan = groupPlan(building, carried, 0, millimetre);
  if (plan === null || carried.length === 0) return { reason: 'no column stands on the footing' };
  const columns: GroupColumn[] = [];
  for (const column of plan.columns) {
    const element = building.elements[column.id];
    if (element?.category !== 'member')
      return { reason: `${column.id} is a concrete column: it carries no take-down (only steel columns of the member analysis do)` };
    const foot = segments.get(column.id)?.[0];
    if (foot === undefined) return { reason: `${element.mark} has no load take-down (the member analysis skipped it)` };
    columns.push({
      id: column.id,
      mark: element.mark,
      x: mm(column.foot[0] - footing.location[0]),
      y: mm(column.foot[1] - footing.location[1]),
      faceX: mm(column.halfX * 2),
      faceY: mm(column.halfY * 2),
      ultimate: foot.axial,
      service: foot.serviceAxial,
    });
  }
  return { columns };
}

/** The steel columns design_footings analyses (columns of the portal frames of every level). */
function portalColumnIds(doc: CadDocument, building: BuildingModel): Set<string> {
  const ids = new Set<string>();
  for (const levelId of building.levelOrder) {
    const resolved = resolveFrameLoads(doc, { levelId });
    if ('reason' in resolved) continue;
    for (const reaction of baseReactions(doc, building, levelId, resolved.loads)) ids.add(reaction.columnId);
  }
  return ids;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** The row of a footing from its design. */
function rowOf(
  footing: FootingElement,
  columns: ReadonlyArray<GroupColumn>,
  before: PadPlan,
  design: GroupDesign,
  allowable: number,
): GroupFootingRow {
  const { bearing, mat, plan } = design;
  return {
    id: footing.id,
    mark: footing.mark,
    kind: footing.combined === undefined ? 'single' : 'combined',
    status: design.status,
    columns: columns.map((column) => ({
      id: column.id,
      mark: column.mark,
      ultimateKn: round1(column.ultimate),
      serviceKn: round1(column.service),
    })),
    sizeBefore: [before.width, before.length, before.thickness],
    sizeAfter: [plan.width, plan.length, plan.thickness],
    eccentricityMm: [round1(bearing.ex), round1(bearing.ey)],
    withinKern: bearing.withinKern,
    bearingKpa: Number.isFinite(bearing.qMax) ? round1(bearing.qMax) : null,
    allowableKpa: allowable,
    bar: mat === null ? null : `H${mat.diameter} @ ${mat.spacing}`,
    shear: mat === null ? null : Math.round(mat.shear * 100) / 100,
    groupPunching: mat === null ? null : Math.round(mat.groupPunching * 100) / 100,
    columnPunching: mat === null ? null : Math.round(mat.columnPunching * 100) / 100,
    note: design.note,
  };
}

/** The footing with the designed plan, thickness and mat (a combined pad grows its edge; its plan is re-derived from the columns). */
function applyDesign(doc: CadDocument, footing: FootingElement, design: GroupDesign): FootingElement {
  const mm = unitsToMm(doc);
  const plan = design.plan;
  const mat = design.mat;
  const reinforcement =
    mat === null
      ? footing.reinforcement
      : { barDiameter: fromMm(doc, mat.diameter), spacing: fromMm(doc, mat.spacing), cover: fromMm(doc, COVER_MM) };
  const base: FootingElement = {
    ...footing,
    thickness: fromMm(doc, plan.thickness),
    ...(reinforcement === undefined ? {} : { reinforcement }),
  };
  if (footing.combined !== undefined) {
    const growth = (plan.width - mm(footing.width)) / 2;
    return { ...base, combined: { ...footing.combined, edge: footing.combined.edge + fromMm(doc, growth) } };
  }
  return { ...base, width: fromMm(doc, plan.width), length: fromMm(doc, plan.length) };
}

/**
 * @affects sets the plan (combined: edge; single: width and length), thickness and bottom mat of the designed footings (apply false: nothing)
 * @invariant loads come from the member analysis of check_steel_members (foot segment of each steel column: 1.35 G + 1.5 Q and characteristic G + Q, incl. column self weight); no column base moment is available, the pad moment is the resultant eccentricity of the column group; pads under portal-frame columns belong to design_footings
 * @failure bad loads / soil / unknown level / footing ids / no footing to design -> no-op
 */
export const designGroupFootings = defineCommand({
  name: 'design_group_footings',
  annotations: { idempotent: true },
  description:
    'Design the pad footings under steel columns that are NOT portal-frame columns (design_footings covers those): single pads and COMBINED pads (add_footing columnIds). Load take-down: the axial force at the foot of every carried column from the same member analysis as check_steel_members ' +
    '(floor beams, equipment, pipes, trays, self weight: factored 1.35 G + 1.5 Q for the mat and characteristic G + Q for the soil), no solver beyond it; column base moments are not available, so the only moment is the eccentricity of the load resultant on the pad. ' +
    'Bearing (service, characteristic loads + pad weight 25 kN/m3): resultant eccentricity e_x, e_y from the pad centre, kern rule e_x/B + e_y/L <= 1/6 (inside: linear pressure q = N/(BL) (1 +- 6 e_x/B +- 6 e_y/L); outside: Meyerhof effective area B - 2 e_x, L - 2 e_y), q_max <= soilBearing (default 150 kPa, as check_foundations). ' +
    'Mat (EN 1992-1-1, C25/30 B500, the pad design of design_footings): the column group as one stiff column (bounding box of the footprints, total factored load and its eccentricity moment) for flexure, one-way shear and punching, and every column punching on its own control perimeter at 2d (beta 1.15, or 1.5 when the perimeter leaves the pad) with the mean ULS pressure deducted. ' +
    'NOT designed: bending between the columns of a combined pad (hogging between them needs a strap beam or top steel), column base moments, settlement. The smallest-volume pad that passes is chosen (plan grows in 100 mm steps, a combined pad grows its edge, thickness 300-1500 mm in 50 mm steps; a pad that already passes is kept); apply false only reports. ' +
    'Returns data { footings: rows { id, mark, kind, status ok | designed | failed | skipped, columns [{ id, mark, ultimateKn, serviceKn }], sizeBefore, sizeAfter [B, L, h mm], eccentricityMm [ex, ey], withinKern, bearingKpa, allowableKpa, bar, shear, groupPunching, columnPunching, note }, changed }.',
  params: z.object({
    levelId: z.string().optional().describe('Only the footings of this level (add_level id). Default: every level.'),
    footingIds: z
      .array(z.string())
      .optional()
      .describe(
        'Footing element ids to design (also pads under portal columns). Default: every footing that carries steel columns outside the moment frames.',
      ),
    soilBearing: z.number().optional().describe('Allowable (SLS) soil bearing pressure, kPa (> 0). Default 150.'),
    floorDeadLoad: z.number().optional().describe('Permanent load of floors, kN/m2 (as check_steel_members). Default 0.5.'),
    imposedLoad: z.number().optional().describe('Imposed load of floors, kN/m2 (as check_steel_members). Default 5.'),
    apply: z.boolean().optional().describe('Store the designed pads (default true); false only reports the rows (a check).'),
  }),
  run: (doc, params): CommandResult => {
    const { floorDeadLoad = 0.5, imposedLoad = 5, soilBearing = DEFAULT_SOIL_BEARING_KPA, apply = true } = params;
    if (!isPositiveNumber(soilBearing)) return noop(doc, 'design_group_footings failed: soilBearing must be a number > 0 (kPa).');
    if (!isNonNegativeNumber(floorDeadLoad) || !isNonNegativeNumber(imposedLoad))
      return noop(doc, 'design_group_footings failed: floorDeadLoad and imposedLoad must be numbers >= 0.');
    const unknownLevel = unknownLevelFailure(doc, 'design_group_footings', params.levelId);
    if (unknownLevel) return unknownLevel;
    const building = getBuilding(doc);
    const footings = Object.values(building.elements).filter(
      (element): element is FootingElement =>
        element.category === 'footing' &&
        (params.levelId === undefined || element.levelId === params.levelId) &&
        (params.footingIds === undefined || params.footingIds.includes(element.id)),
    );
    const unknown = (params.footingIds ?? []).filter((id) => building.elements[id]?.category !== 'footing');
    if (unknown.length > 0) return noop(doc, `design_group_footings failed: no footing ${unknown.join(', ')}.`);
    if (footings.length === 0) return noop(doc, 'design_group_footings failed: no footing to design.');
    const analysis = analyseSteelStructure(doc, {
      floorDeadLoad,
      imposedLoad,
      pipeContentDensity: 1000,
      cableTrayWeight: 75,
      notionalFactor: 0.005,
      deflectionRatio: 250,
      swayRatio: 300,
    });
    const portalColumns = portalColumnIds(doc, building);
    const rows: GroupFootingRow[] = [];
    let next = building;
    const changed: string[] = [];
    for (const footing of footings) {
      const taken = columnsOfFooting(doc, building, footing, analysis.columnSegments);
      const before = planOf(doc, footing);
      const kind = footing.combined === undefined ? 'single' : 'combined';
      const skipped = (note: string): GroupFootingRow => ({
        id: footing.id,
        mark: footing.mark,
        kind,
        status: 'skipped',
        columns: [],
        sizeBefore: [before.width, before.length, before.thickness],
        sizeAfter: [before.width, before.length, before.thickness],
        eccentricityMm: [0, 0],
        withinKern: null,
        bearingKpa: null,
        allowableKpa: soilBearing,
        bar: null,
        shear: null,
        groupPunching: null,
        columnPunching: null,
        note,
      });
      if ('reason' in taken) {
        if (params.footingIds !== undefined) rows.push(skipped(taken.reason));
        continue;
      }
      if (
        params.footingIds === undefined &&
        footing.combined === undefined &&
        taken.columns.some((column) => portalColumns.has(column.id))
      ) {
        rows.push(skipped('under a portal-frame column: designed by design_footings'));
        continue;
      }
      const design = designGroupPad(taken.columns, before, soilBearing, footing.combined === undefined ? 1 : 2);
      rows.push(rowOf(footing, taken.columns, before, design, soilBearing));
      if (
        apply &&
        design.status !== 'failed' &&
        (design.status === 'designed' || footing.reinforcement === undefined || design.mat !== null)
      ) {
        const updated = applyDesign(doc, footing, design);
        if (JSON.stringify(updated) !== JSON.stringify(footing)) {
          next = withElement(next, updated);
          changed.push(footing.id);
        }
      }
    }
    if (rows.length === 0)
      return noop(
        doc,
        'design_group_footings failed: no footing carries steel columns outside the moment frames (add_footing columnIds, or give footingIds).',
      );
    const document = changed.length > 0 ? regenerateBuilding(doc, next) : doc;
    const designed = rows.filter((row) => row.status === 'designed' || row.status === 'ok');
    const failed = rows.filter((row) => row.status === 'failed');
    const size = (row: GroupFootingRow): string =>
      `${row.mark} ${row.sizeBefore.map(Math.round).join('x')} -> ${row.sizeAfter.map(Math.round).join('x')}`;
    return {
      document,
      summary:
        `Designed ${designed.length} of ${rows.length} footing(s) under non-portal columns (soil ${soilBearing} kPa, C25/30 B500, G ${floorDeadLoad} + Q ${imposedLoad} kN/m2 floors; sizes B x L x h mm): ` +
        `${designed.length > 0 ? briefList(designed, (row) => `${size(row)} ${row.bar ?? ''} q ${row.bearingKpa ?? '-'} kPa, e [${row.eccentricityMm.join(', ')}] mm${row.withinKern ? '' : ' (outside the kern)'}`, 8, '; ') : 'none'}. ` +
        `${failed.length > 0 ? `${failed.length} not sized: ${briefList(failed, (row) => `${row.mark} (${row.note})`, 8, '; ')}. ` : ''}` +
        `${rows.filter((row) => row.status === 'skipped').length > 0 ? `${rows.filter((row) => row.status === 'skipped').length} skipped. ` : ''}${apply ? `${changed.length} footing(s) changed` : 'report only'}. Between-column bending of combined pads is not designed.`,
      affected: apply ? elementAffected(document, changed) : [],
      data: { footings: rows, changed },
    };
  },
});
