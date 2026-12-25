/** design_group_footings: load take-down and design of the pads under non-portal columns, single or combined (S3P-STR-17). */

import type { CadDocument, Vec3 } from '@core/model/types';
import type { BuildingModel, FootingElement, SteelMemberElement } from '@aec/building/types';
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
  /** Top bars along the column line (combined pads with hogging between the columns), and the strip actions: moments kN.m/m, shear utilisation. */
  readonly topBar: string | null;
  readonly strip: {
    readonly axis: 'x' | 'y';
    readonly saggingKnm: number;
    readonly hoggingKnm: number;
    readonly shearUtilisation: number;
  } | null;
  readonly shear: number | null;
  readonly groupPunching: number | null;
  readonly columnPunching: number | null;
  readonly note: string;
}

const planOf = (doc: CadDocument, footing: FootingElement): PadPlan => {
  const mm = unitsToMm(doc);
  return { width: mm(footing.width), length: mm(footing.length), thickness: mm(footing.thickness) };
};

type FootLoad = { axial: number; serviceAxial: number };

/** Axis ends of a steel column in absolute millimetres: [lower, upper]. */
function columnEnds(doc: CadDocument, building: BuildingModel, column: SteelMemberElement): [Vec3, Vec3] | null {
  const level = building.levels[column.levelId];
  if (level === undefined) return null;
  const mm = unitsToMm(doc);
  const ends = [column.start, column.end].map((p): Vec3 => [mm(p[0]), mm(p[1]), mm(level.elevation + p[2])]) as [Vec3, Vec3];
  return ends[0][2] <= ends[1][2] ? ends : [ends[1], ends[0]];
}

/**
 * The foot load of a column plus the foot loads of every steel column standing on it (their lower end meets its upper end within 25 mm), recursively and cycle-safe: split or stacked
 * columns carry what is above them (each foot segment of the member analysis holds the loads of its own member only).
 */
function takeDown(
  doc: CadDocument,
  building: BuildingModel,
  column: SteelMemberElement,
  segments: ReadonlyMap<string, ReadonlyArray<FootLoad>>,
  seen: Set<string>,
): FootLoad | null {
  seen.add(column.id);
  const own = segments.get(column.id)?.[0];
  const ends = columnEnds(doc, building, column);
  if (own === undefined || ends === null) return null;
  const total = { axial: own.axial, serviceAxial: own.serviceAxial };
  for (const other of Object.values(building.elements)) {
    if (other.category !== 'member' || other.role !== 'column' || seen.has(other.id)) continue;
    const otherEnds = columnEnds(doc, building, other);
    if (otherEnds === null || Math.hypot(otherEnds[0][0] - ends[1][0], otherEnds[0][1] - ends[1][1], otherEnds[0][2] - ends[1][2]) > 25)
      continue;
    const above = takeDown(doc, building, other, segments, seen);
    if (above !== null) {
      total.axial += above.axial;
      total.serviceAxial += above.serviceAxial;
    }
  }
  return total;
}

/** The carried columns of a footing with their take-down loads, or the reason there are none. */
function columnsOfFooting(
  doc: CadDocument,
  building: BuildingModel,
  footing: FootingElement,
  segments: ReadonlyMap<string, ReadonlyArray<FootLoad>>,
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
    const foot = takeDown(doc, building, element, segments, new Set());
    if (foot === null) return { reason: `${element.mark} has no load take-down (the member analysis skipped it)` };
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

/** One decimal, never -0. */
const round1 = (value: number): number => Math.round(value * 10) / 10 + 0;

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
    topBar: mat?.beam?.top == null ? null : `H${mat.beam.top.diameter} @ ${mat.beam.top.spacing} along ${mat.beam.axis}`,
    strip:
      mat?.beam == null
        ? null
        : {
            axis: mat.beam.axis,
            saggingKnm: round1(mat.beam.sagging),
            hoggingKnm: round1(mat.beam.hogging),
            shearUtilisation: Math.round(mat.beam.shearUtilisation * 100) / 100,
          },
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
  delete base.topReinforcement;
  const top = mat?.beam?.top;
  if (mat?.beam != null && top != null)
    base.topReinforcement = {
      barDiameter: fromMm(doc, top.diameter),
      spacing: fromMm(doc, top.spacing),
      cover: fromMm(doc, COVER_MM),
      direction: mat.beam.axis,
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
    '(floor beams, slabs with their own weight, equipment, pipes, trays, self weight: factored 1.35 G + 1.5 Q for the mat and characteristic G + Q for the soil), no solver beyond it; column base moments are not available, so the only moment is the eccentricity of the load resultant on the pad. ' +
    'Stacked / split columns carry what stands on them (the foot loads of the columns whose lower end meets the upper end are added, recursively). ' +
    "Bearing (service, characteristic loads + pad weight 25 kN/m3), one model on both sides of the kern: the load acts on the effective area B - 2 e_x, L - 2 e_y (Meyerhof, EN 1997-1 Annex D.3), q = N / (B' L'), against soilBearing (default 150 kPa, as check_foundations); an eccentricity beyond a third of the side (EN 1997-1 6.5.4) or no net compression refuses the pad (status failed); the kern flag (e_x/B + e_y/L <= 1/6) and the linear minimum pressure are reported. " +
    "Mat (EN 1992-1-1, C25/30 B500): the column group as one stiff column (bounding box of the footprints, total factored load, eccentricity moment) for the cantilevers, one-way shear and group punching; for two or more columns ALSO the pad as a beam along the column line on the linear ULS soil pressure (statics: moments and shears of the column loads against the pressure): sagging bottom steel at the overhangs, hogging TOP steel between the columns (stored as topReinforcement), shear at d from the column faces against vRd,c, minimum steel 0.26 fctm/fyk b d; and every column punching on its own control perimeters at a in (0, 2d] clipped to the pad, the soil pressure deducted over the clipped area (at most the column's share of the pad), resistance enhanced by 2d/a (6.4.4(2)), beta 1.15 or 1.5 when the perimeter leaves the pad. " +
    'NOT designed: column base moments, torsion across the strip, settlement, the transverse strip under each column of a pad longer than wide beyond the stiff-column cantilever. A pad that fails any check is NOT changed and not stored (status failed with the reason). The smallest-volume pad that passes is chosen (plan grows in 100 mm steps, a combined pad grows its edge, thickness from the current one to 1500 mm in 50 mm steps, a pad is never reduced; a pad that already passes is kept); apply false only reports. ' +
    'Returns data { footings: rows { id, mark, kind, status ok | designed | failed | skipped, columns [{ id, mark, ultimateKn, serviceKn }], sizeBefore, sizeAfter [B, L, h mm], eccentricityMm [ex, ey], withinKern, bearingKpa, allowableKpa, bar, topBar, strip { axis, saggingKnm, hoggingKnm, shearUtilisation }, shear, groupPunching, columnPunching, note }, changed, warnings (floor and equipment loads the take-down left out) }.',
  params: z.object({
    levelId: z.string().optional().describe('Only the footings of this level (add_level id). Default: every level.'),
    footingIds: z
      .array(z.string())
      .optional()
      .describe(
        'Footing element ids to design (also pads under portal columns). Default: every footing that carries steel columns outside the moment frames.',
      ),
    soilBearing: z.number().optional().describe('Allowable (SLS) soil bearing pressure, kPa (> 0). Default 150.'),
    floorDeadLoad: z
      .number()
      .optional()
      .describe('Permanent load of floors, kN/m2, on top of the slab own weight (as check_steel_members). Default 0.5.'),
    slabSelfWeight: z
      .boolean()
      .optional()
      .describe(
        'Add the own weight of the floor slabs (as check_steel_members): thickness x unit weight, concrete 25 kN/m3. Default true; false when floorDeadLoad already contains it.',
      ),
    imposedLoad: z.number().optional().describe('Imposed load of floors, kN/m2 (as check_steel_members). Default 5.'),
    apply: z.boolean().optional().describe('Store the designed pads (default true); false only reports the rows (a check).'),
  }),
  run: (doc, params): CommandResult => {
    const { floorDeadLoad = 0.5, slabSelfWeight = true, imposedLoad = 5, soilBearing = DEFAULT_SOIL_BEARING_KPA, apply = true } = params;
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
      slabSelfWeight,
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
        topBar: null,
        strip: null,
        shear: null,
        groupPunching: null,
        columnPunching: null,
        note,
      });
      if ('reason' in taken) {
        if (params.footingIds !== undefined) rows.push(skipped(taken.reason));
        continue;
      }
      if (params.footingIds === undefined && taken.columns.some((column) => portalColumns.has(column.id))) {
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
        `Designed ${designed.length} of ${rows.length} footing(s) under non-portal columns (soil ${soilBearing} kPa, C25/30 B500, G ${floorDeadLoad}${slabSelfWeight ? ' + slab own weight' : ''} + Q ${imposedLoad} kN/m2 floors; sizes B x L x h mm): ` +
        `${designed.length > 0 ? briefList(designed, (row) => `${size(row)} ${row.bar ?? ''} q ${row.bearingKpa ?? '-'} kPa, e [${row.eccentricityMm.join(', ')}] mm${row.withinKern ? '' : ' (outside the kern)'}`, 8, '; ') : 'none'}. ` +
        `${failed.length > 0 ? `${failed.length} not sized: ${briefList(failed, (row) => `${row.mark} (${row.note})`, 8, '; ')}. ` : ''}` +
        `${rows.filter((row) => row.status === 'skipped').length > 0 ? `${rows.filter((row) => row.status === 'skipped').length} skipped. ` : ''}${apply ? `${changed.length} footing(s) changed` : 'report only'}.${analysis.areaWarnings.length > 0 ? ` ${analysis.areaWarnings.length} load warning(s) in data.warnings.` : ''} Between-column bending of combined pads is not designed.`,
      affected: apply ? elementAffected(document, changed) : [],
      data: { footings: rows, changed, warnings: analysis.areaWarnings },
    };
  },
});
