/** Trench commands (S3P-M11, FR-S3P-49): add, update, and the quantities with the cover check. */

import { commandCatalog, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { report } from '@core/commands/noop';
import { toMetres } from '@core/model/units';
import type { CivilModel, TrenchObject } from '@aec/civil/types';
import { commitCivil } from '../evaluate';
import { civilObject, civilObjectsOf, getCivil, nextCivilId, toMetresText, withObject } from '../model';
import { groundOf, pathLength, trenchQuantities, type TrenchQuantities } from './geometry';
import { refuseTrench } from './trenchCodes';
import { missingContained, trenchFields, trenchProblem } from './trenchFields';
import { trenchFindings, trenchFindingsOf } from './trenchFindings';

type Section = { type: 'rectangular' | 'trapezoidal'; bottomWidth: number; sideSlope?: number | undefined };

const sectionOf = (section: Section): TrenchObject['section'] => ({
  type: section.type,
  bottomWidth: section.bottomWidth,
  sideSlope: section.sideSlope ?? 0,
});

/** The defined entries of `fields` (an exact-optional record has no key for an absent value). */
function definedOnly<T extends Record<string, unknown>>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

const m = (doc: CadDocument, value: number): number => +toMetres(doc, value).toFixed(6);
const m3 = (doc: CadDocument, value: number): number => {
  const metres = toMetres(doc, 1);
  return +(value * metres * metres * metres).toFixed(6);
};

/** The quantities of a trench in metres and cubic metres (rounded to 1e-6). */
function row(doc: CadDocument, civil: CivilModel, trench: TrenchObject): Record<string, unknown> {
  const q: TrenchQuantities = trenchQuantities(trench, groundOf(civil, trench));
  const cover = (value: number | null): number | null => (value === null ? null : m(doc, value));
  return {
    id: trench.id,
    name: trench.name,
    lengthM: m(doc, q.length),
    groundKnown: q.groundKnown,
    startDepthM: m(doc, q.startDepth),
    minDepthM: m(doc, q.minDepth),
    endDepthM: m(doc, q.endDepth),
    startAreaM2: +(q.startArea * toMetres(doc, 1) * toMetres(doc, 1)).toFixed(6),
    endAreaM2: +(q.endArea * toMetres(doc, 1) * toMetres(doc, 1)).toFixed(6),
    excavationM3: m3(doc, q.excavation),
    beddingM3: m3(doc, q.bedding),
    carrierM3: m3(doc, q.carrier),
    surroundM3: m3(doc, q.surround),
    concreteM3: m3(doc, q.concrete),
    backfillM3: m3(doc, q.backfill),
    startCoverM: cover(q.startCover),
    endCoverM: cover(q.endCover),
    minCoverM: cover(q.minCover),
  };
}

/**
 * @affects creates 1 trench civil object (excavation body mesh, plan centreline, label)
 * @invariant stored in document units; the bottom is linear between the inverts under a level ground; the candidate is judged by the load validator, so every stored trench reloads
 * @failure bad path / section / depth / bedding -> TRN_PATH_INVALID / TRN_SECTION_INVALID / TRN_DEPTH_INVALID; a contained id that does not exist -> TRN_CONTAINED_UNKNOWN
 */
export const addTrench = defineCommand({
  name: 'add_trench',
  description:
    'Place a trench (a civil excavation for buried pipe, conduit or duct bank): a plan path of points with optional circular curves (radii, as an alignment), a cross-section (rectangular, or trapezoidal with a side slope) ' +
    'and the elevation of the trench BOTTOM at the start and end (startInvert, endInvert: a fall is linear between) under a level groundElevation OR a civil surface (surfaceId: the ground is its TIN elevation along the path, so depth, cover and excavation follow the terrain; the path must lie on the surface), all in document units. Optional carrier { width, height } (the pipe / duct bank resting on the ' +
    'bedding), bedding thickness, concreteBed (concrete bedding), surround (concrete around the carrier), minCover and contains (ids of runs / elements placed in it, which never clash with it). ' +
    'The trench is a keep-clear excavation in check_clashes (clearance kind) and exports to IFC as an IfcBuildingElementProxy of type TRENCH (IFC4 has no earthworks entity; export_ifc with schema IFC4X3 writes IfcEarthworksCut TRENCH). ' +
    'Returns data = { trenchId, quantities } (m, m3: excavation = length x section area, backfill, concrete, cover); affected = [trenchId, ...entities]. Next: trench_quantities, check_clashes, update_trench.',
  params: z.object({
    name: z.string().optional().describe('Display name. Default "TR<n>".'),
    points: trenchFields.points,
    radii: trenchFields.radii,
    section: trenchFields.section,
    startInvert: trenchFields.startInvert,
    endInvert: trenchFields.endInvert,
    groundElevation: trenchFields.groundElevation.optional(),
    surfaceId: trenchFields.surfaceId.optional(),
    carrier: trenchFields.carrier.optional(),
    bedding: trenchFields.bedding.optional(),
    concreteBed: trenchFields.concreteBed.optional(),
    surround: trenchFields.surround.optional(),
    minCover: trenchFields.minCover.optional(),
    contains: trenchFields.contains.optional(),
  }),
  run: (doc, params): CommandResult => {
    const civil = getCivil(doc);
    const id = nextCivilId(civil, 'trench');
    const trench: TrenchObject = {
      id,
      category: 'trench',
      name: params.name?.trim() || `TR${civilObjectsOf(civil, 'trench').length + 1}`,
      entityIds: [],
      points: params.points.map((point): [number, number] => [point[0], point[1]]),
      radii: params.radii ?? params.points.slice(2).map(() => 0),
      section: sectionOf(params.section),
      startInvert: params.startInvert,
      endInvert: params.endInvert,
      ...(params.groundElevation === undefined ? {} : { groundElevation: params.groundElevation }),
      ...(params.surfaceId === undefined ? {} : { surfaceId: params.surfaceId }),
      ...(params.carrier === undefined ? {} : { carrier: params.carrier }),
      ...(params.bedding === undefined ? {} : { bedding: params.bedding }),
      ...(params.concreteBed === undefined ? {} : { concreteBed: params.concreteBed }),
      ...(params.surround === undefined ? {} : { surround: params.surround }),
      ...(params.minCover === undefined ? {} : { minCover: params.minCover }),
      ...(params.contains === undefined ? {} : { contains: [...new Set(params.contains)] }),
    };
    const problem = trenchProblem(civil, trench);
    if (problem !== null) return refuseTrench(doc, 'add_trench', problem.code, problem.message, [], [problem.path]);
    const unknown = missingContained(doc, trench.contains ?? []);
    if (unknown.length > 0)
      return refuseTrench(doc, 'add_trench', 'TRN_CONTAINED_UNKNOWN', `no run or element ${unknown.join(', ')}`, unknown, ['contains']);
    const quantities = row(doc, civil, trench);
    return commitCivil(
      doc,
      withObject(civil, trench),
      [id],
      `Added trench ${trench.name} (${id}): ${toMetresText(doc, pathLength(trench))} m long, ${quantities['startDepthM']} to ${quantities['endDepthM']} m deep, excavation ${quantities['excavationM3']} m3.`,
      { trenchId: id, quantities },
    );
  },
});

/**
 * @affects regenerates 1 trench (body, centreline, label); the quantities follow
 * @invariant a field left out keeps its value; null removes carrier, bedding, surround, minCover; the edited trench is judged as a new one
 * @failure unknown trench -> TRN_UNKNOWN; bad path / section / depth -> as add_trench; an unchanged call changes nothing (affected [])
 */
export const updateTrench = defineCommand({
  name: 'update_trench',
  description:
    'Edit a trench by id (add_trench): any of name, points, radii, section, startInvert, endInvert, groundElevation or surfaceId (one replaces the other), carrier, bedding, concreteBed, surround, minCover, contains; a field left out is kept, ' +
    'null removes carrier, bedding, surround or minCover; contains replaces the list ([] clears it). The edited trench must be valid as a new one (add_trench refusals). Returns data = { trenchId, quantities }; ' +
    'affected = [trenchId, ...entities] ([] when nothing changed).',
  params: z.object({
    trenchId: z.string().min(1).describe('Trench id, e.g. "trench-1".'),
    name: z.string().optional().describe('New display name.'),
    points: trenchFields.points.optional(),
    radii: trenchFields.radii,
    section: trenchFields.section.optional(),
    startInvert: trenchFields.startInvert.optional(),
    endInvert: trenchFields.endInvert.optional(),
    groundElevation: trenchFields.groundElevation.optional(),
    surfaceId: trenchFields.surfaceId.optional(),
    carrier: trenchFields.carrier.nullable().optional(),
    bedding: trenchFields.bedding.nullable().optional(),
    concreteBed: trenchFields.concreteBed.optional(),
    surround: trenchFields.surround.nullable().optional(),
    minCover: trenchFields.minCover.nullable().optional(),
    contains: trenchFields.contains.optional(),
  }),
  run: (doc, params): CommandResult => {
    const civil = getCivil(doc);
    const trench = civilObject(civil, params.trenchId, 'trench');
    if (trench === undefined)
      return refuseTrench(doc, 'update_trench', 'TRN_UNKNOWN', `no trench "${params.trenchId}"`, [params.trenchId], ['trenchId']);
    const { carrier, bedding, surround, minCover, contains, groundElevation, surfaceId, ...rest } = trench;
    void [carrier, bedding, surround, minCover, contains, groundElevation, surfaceId];
    const pick = <T>(given: T | null | undefined, kept: T | undefined): T | undefined => (given === null ? undefined : (given ?? kept));
    const points = params.points?.map((point): [number, number] => [point[0], point[1]]) ?? trench.points;
    const edited: TrenchObject = {
      ...rest,
      name: params.name?.trim() || trench.name,
      points,
      radii: params.radii ?? (params.points === undefined ? trench.radii : points.slice(2).map(() => 0)),
      section: params.section === undefined ? trench.section : sectionOf(params.section),
      startInvert: params.startInvert ?? trench.startInvert,
      endInvert: params.endInvert ?? trench.endInvert,
      ...definedOnly({
        groundElevation: params.surfaceId !== undefined ? params.groundElevation : (params.groundElevation ?? trench.groundElevation),
        surfaceId: params.groundElevation !== undefined ? params.surfaceId : (params.surfaceId ?? trench.surfaceId),
        carrier: pick(params.carrier, trench.carrier),
        bedding: pick(params.bedding, trench.bedding),
        concreteBed: params.concreteBed ?? trench.concreteBed,
        surround: pick(params.surround, trench.surround),
        minCover: pick(params.minCover, trench.minCover),
        contains: params.contains === undefined ? trench.contains : [...new Set(params.contains)],
      }),
    };
    const problem = trenchProblem(civil, edited);
    if (problem !== null) return refuseTrench(doc, 'update_trench', problem.code, problem.message, [trench.id], [problem.path]);
    const unknown = params.contains === undefined ? [] : missingContained(doc, edited.contains ?? []);
    if (unknown.length > 0)
      return refuseTrench(doc, 'update_trench', 'TRN_CONTAINED_UNKNOWN', `no run or element ${unknown.join(', ')}`, unknown, ['contains']);
    if (JSON.stringify(edited) === JSON.stringify(trench))
      return {
        document: doc,
        summary: `update_trench: ${trench.id} already has these values; nothing changed.`,
        affected: [],
        data: { trenchId: trench.id, quantities: row(doc, civil, trench) },
      };
    return commitCivil(
      doc,
      withObject(civil, edited),
      [trench.id],
      `Updated trench ${edited.name} (${trench.id}): excavation ${row(doc, civil, edited)['excavationM3']} m3.`,
      { trenchId: trench.id, quantities: row(doc, civil, edited) },
    );
  },
});

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant closed forms, not samples: excavation = length x (b (d0 + d1) / 2 + s (d0^2 + d0 d1 + d1^2) / 3) for bottom width b, side slope s and depths d0, d1; so a 600 x 900 section over 20 m is 10.8 m3
 * @failure unknown trench -> TRN_UNKNOWN
 */
export const trenchQuantitiesCommand = defineCommand({
  name: 'trench_quantities',
  description:
    'Query: quantities and checks of the trenches (all, or one by trenchId). Per trench: lengthM (plan, along tangents and arcs), start / end depth, section area, excavationM3 (length x section area, exact closed form for the linear fall), ' +
    'beddingM3, carrierM3, surroundM3, concreteM3 (concrete bedding + surround), backfillM3 (excavation less bedding, surround and carrier) and the cover over the carrier (or its surround) at both ends. ' +
    'data.findings: TRN_COVER_LOW (cover below the trench minCover), TRN_CONTAINED_MISSING (a listed run / element is gone). Does not modify the document. Next: update_trench to fix, check_clashes.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({ trenchId: z.string().min(1).optional().describe('One trench (add_trench data.trenchId). Default every trench.') }),
  run: (doc, { trenchId }): CommandResult => {
    const civil = getCivil(doc);
    const one = trenchId === undefined ? undefined : civilObject(civil, trenchId, 'trench');
    if (trenchId !== undefined && one === undefined)
      return refuseTrench(doc, 'trench_quantities', 'TRN_UNKNOWN', `no trench "${trenchId}"`, [trenchId], ['trenchId']);
    const trenches = one === undefined ? civilObjectsOf(civil, 'trench') : [one];
    const rows = trenches.map((trench) => row(doc, civil, trench));
    const findings = one === undefined ? trenchFindings(doc) : trenchFindingsOf(doc, one);
    const total = (key: string): number => +rows.reduce((sum, entry) => sum + (entry[key] as number), 0).toFixed(6);
    const totals = {
      lengthM: total('lengthM'),
      excavationM3: total('excavationM3'),
      concreteM3: total('concreteM3'),
      backfillM3: total('backfillM3'),
    };
    return report(
      doc,
      `trench_quantities: ${rows.length} trench(es), ${totals.lengthM} m, excavation ${totals.excavationM3} m3, concrete ${totals.concreteM3} m3${findings.length === 0 ? '' : `; ${findings.length} finding(s)`}.`,
      { trenches: rows, totals, findings },
    );
  },
});

export const trenchCommands = commandCatalog(addTrench, updateTrench, trenchQuantitiesCommand);
