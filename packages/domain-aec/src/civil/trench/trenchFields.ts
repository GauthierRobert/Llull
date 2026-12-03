/** Shared parameter fields and the candidate check of add_trench / update_trench: the object is built first and judged by the load validator (one bounds source). */

import { vec2, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CivilModel, TrenchObject } from '@aec/civil/types';
import { maxOf } from '@lib/arrayExtrema';
import { groundOf, trenchStations } from './geometry';
import { getBuilding } from '../../building/model';
import { getHvac } from '../../systems/hvac/model';
import { getElectrical } from '../../systems/electrical/model';
import { getPiping } from '../../plant/piping/model';
import { MAX_SIDE_SLOPE, MAX_TRENCH_CONTAINS, MAX_TRENCH_ID_LENGTH, MAX_TRENCH_POINTS } from './bounds';
import { TRENCH_CHECKS } from './trenchValidate';

export const trenchFields = {
  points: z
    .array(vec2('Point of intersection [x, y], document units.'))
    .min(2)
    .max(MAX_TRENCH_POINTS)
    .describe('Plan path: start, interior points of intersection, end; consecutive points must differ.'),
  radii: z
    .array(z.number().min(0))
    .max(MAX_TRENCH_POINTS)
    .optional()
    .describe('Circular curve radius per interior point (0 = sharp corner); length = points - 2. Omit for all sharp corners.'),
  section: z
    .object({
      type: z.enum(['rectangular', 'trapezoidal']).describe('rectangular: vertical sides; trapezoidal: sides lean out by sideSlope.'),
      bottomWidth: z.number().positive().describe('Width of the trench bottom, document units.'),
      sideSlope: z
        .number()
        .min(0)
        .max(MAX_SIDE_SLOPE)
        .optional()
        .describe('Trapezoidal only: horizontal per 1 vertical (> 0, at most 10); omit or 0 for a rectangular section.'),
    })
    .describe('Cross-section of the excavation.'),
  startInvert: z.number().describe('Elevation of the trench BOTTOM at the start of the path, document units.'),
  endInvert: z.number().describe('Elevation of the trench bottom at the end of the path; the bottom is linear between (a fall).'),
  groundElevation: z
    .number()
    .describe('Elevation of the level ground the trench is cut from; depth = ground - invert. Give this or surfaceId.'),
  surfaceId: z
    .string()
    .min(1)
    .max(MAX_TRENCH_ID_LENGTH)
    .describe(
      'Civil surface id (create_surface) the trench is cut from: the ground is the TIN elevation at each station along the path, so cover and excavation follow the terrain. Give this or groundElevation.',
    ),
  carrier: z
    .object({
      width: z.number().positive().describe('Outside width of the carrier, document units.'),
      height: z.number().positive().describe('Outside height of the carrier, document units.'),
    })
    .describe('Outside size of the pipe, conduit or duct bank carried, centred on the trench and resting on the bedding.'),
  bedding: z.number().min(0).describe('Bedding thickness under the carrier, document units (0 = none).'),
  concreteBed: z.boolean().describe('The bedding layer is concrete (counted in the concrete quantity); default sand / granular.'),
  surround: z.number().min(0).describe('Concrete surround thickness on every side of the carrier (needs a carrier); 0 = none.'),
  minCover: z.number().min(0).describe('Required cover: ground to the top of the carrier (or its surround); less is TRN_COVER_LOW.'),
  contains: z
    .array(z.string().min(1).max(MAX_TRENCH_ID_LENGTH))
    .max(MAX_TRENCH_CONTAINS)
    .describe(
      'Ids of the runs / elements placed in the trench (pipe, duct, containment run ids, building elements, civil pipes): no clash with it.',
    ),
};

/** The trench as the validator reads it (plain JSON record). */
const asRecord = (trench: TrenchObject): Record<string, unknown> => ({ ...trench });

/**
 * The first problem of a trench candidate: the load validator's checks, with the refusal code and parameter each maps to, then the checks that need the civil model:
 * the surface exists and covers the whole path, the bottom is below the ground at every station, and no curve is tighter than the widest top half-width.
 */
export function trenchProblem(civil: CivilModel, trench: TrenchObject): { code: string; message: string; path: string } | null {
  const record = asRecord(trench);
  for (const { code, path, check } of TRENCH_CHECKS) {
    const message = check(record);
    if (message !== null) return { code, message, path };
  }
  const ground = groundOf(civil, trench);
  const stations = trenchStations(trench, ground);
  const depth = (message: string): { code: string; message: string; path: string } => ({
    code: 'TRN_DEPTH_INVALID',
    message,
    path: trench.surfaceId === undefined ? 'groundElevation' : 'surfaceId',
  });
  if (stations.length < 2)
    return depth(
      trench.surfaceId === undefined
        ? 'the path has no length'
        : `surface ${trench.surfaceId} does not exist or does not cover the whole path`,
    );
  const shallow = stations.find((station) => !(station.depth > 0));
  if (shallow !== undefined)
    return depth(
      `the trench bottom is not below the ground at [${shallow.point.map((v) => +v.toFixed(3)).join(', ')}] (ground ${+shallow.ground.toFixed(3)}, invert ${+shallow.invert.toFixed(3)})`,
    );
  const halfTop = maxOf(stations.map((station) => station.topHalfWidth));
  const tight = trench.radii.findIndex((radius) => radius > 0 && radius < halfTop);
  return tight < 0
    ? null
    : {
        code: 'TRN_PATH_INVALID',
        message: `the curve at point ${tight + 1} has a radius below the top half-width of the trench (${+halfTop.toFixed(3)}): the inside of the excavation would fold`,
        path: 'radii',
      };
}

/** Ids of `contains` that name nothing in the document now. */
export function missingContained(doc: CadDocument, ids: readonly string[]): string[] {
  const building = getBuilding(doc).elements;
  const [piping, hvac, electrical] = [getPiping(doc).runs, getHvac(doc).runs, getElectrical(doc).runs];
  const civil = doc.civil?.objects ?? {};
  return ids.filter((id) => ![building, piping, hvac, electrical, civil].some((table) => Object.hasOwn(table, id)));
}
