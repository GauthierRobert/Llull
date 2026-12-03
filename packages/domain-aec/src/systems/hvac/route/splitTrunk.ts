/** `split_duct_trunk` (FR-S3P-02, S3P-HVA-03): Smart 3D "Division" of a trunk into 2 or 3 outlets at one point, with the spec tee / take-off fittings. */

import { appendAll } from '@lib/appendAll';
import { own } from '../../shared/own';
import { defineCommand, looseVec3, z } from '@core/commands/schema';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { angleBetweenDeg, COMPASS_NAMES, legVector, unitVector, type Compass } from '../../shared/linearRoute';
import { refuse } from '../codes';
import { DUCT_SHAPES, getHvac, type DuctShape } from '../model';
import { fittingOf } from './geometry';

const SAME_DIRECTION_DEG = 1;
const MAX_OUTLETS = 3;

const outlet = z.object({
  legs: z
    .array(
      z.object({
        direction: z
          .union([z.enum(COMPASS_NAMES), looseVec3('Direction vector [dx, dy, dz].')])
          .describe('Compass name ("+X" ... "-Z") or a direction vector.'),
        length: z.number().describe('Leg length along the direction, mm, corner to corner (> 0).'),
      }),
    )
    .min(1)
    .describe(
      'Legs of the outlet from the trunk. The first leg gives the direction the outlet leaves the trunk (across it, not along it).',
    ),
  shape: z.enum(DUCT_SHAPES).optional().describe('Shape of the outlet (default: the trunk shape).'),
  size: z
    .union([
      z.literal('auto'),
      z.object({
        diameterMm: z.number().describe('Round diameter, mm.').optional(),
        widthMm: z.number().describe('Rectangular width, mm.').optional(),
        depthMm: z.number().describe('Rectangular depth, mm.').optional(),
        majorMm: z.number().describe('Flat-oval major axis, mm.').optional(),
        minorMm: z.number().describe('Flat-oval minor axis, mm.').optional(),
      }),
    ])
    .optional()
    .describe('"auto" (size_ducts picks it, default) or a spec size of the outlet shape.'),
  insulationId: z.string().optional().describe('Insulation row of the spec for this outlet (route_duct insulationId).'),
  liningId: z.string().optional().describe('Lining row of the spec for this outlet (route_duct liningId).'),
});

type Outlet = z.infer<typeof outlet>;

/** The unit direction an outlet leaves along (its first leg). */
const leaving = (item: Outlet): ReturnType<typeof unitVector> =>
  unitVector(legVector((item.legs[0] as { direction: Compass | Vec3 }).direction));

/**
 * @affects systems.hvac.runs: 2 or 3 new outlet runs starting on the trunk at atMm (one `route_duct` each); derived bodies of each; the trunk is unchanged and continues in line
 * @invariant atomic: every outlet routes or nothing changes; the outlets share one station of the trunk and leave in distinct directions across it; the fitting is the spec tee / take-off row of the trunk shape (as route_duct from { run, atMm }); same system and spec as the trunk
 * @failure unknown trunk -> HVC_RUN_UNKNOWN; non-mm document -> HVC_UNITS_UNSUPPORTED; 1 or more than 3 outlets, or two outlets leaving the same way -> HVC_ROUTE_INVALID; no tee / take-off row -> HVC_NO_FITTING; any outlet refused by route_duct -> that code (nothing changes)
 */
export const splitDuctTrunk = defineCommand({
  name: 'split_duct_trunk',
  description:
    'Division: split a duct trunk into 2 or 3 outlets at one point (Smart 3D Division, 2 / 3 port). Each outlet is a duct run leaving the trunk at atMm (distance from the trunk start, on a straight stretch clear of elbows) across it, in its own direction, ' +
    'size and shape, with the spec tee / take-off fitting of the trunk shape (HVC_NO_FITTING when the spec has none); a spec has no single division / cross row, so a division of n outlets is n tee / take-off fittings, each costed by hvac_pressure_drop and counted by hvac_takeoff (data.fittings = n); the trunk continues in line. Outlets must leave in distinct directions (two on opposite sides make a cross). ' +
    'Same as one route_duct from { run, atMm } per outlet, done atomically: when one outlet is refused nothing changes. Outlet size "auto" is picked by size_ducts. Document must be in mm. ' +
    'data = { trunkRunId, atMm, systemId, specId, fitting (tee or takeoff row type of the trunk shape), fittings (number of fittings = outlets), outlets: [{ runId, direction, shape }] }; affected = the outlet run ids, then their derived entities.',
  params: z.object({
    runId: z.string().min(1).describe('Id of the trunk duct run (affected[0] of route_duct).'),
    atMm: z
      .number()
      .positive()
      .max(1e9)
      .describe('Division point: distance from the trunk start along its centreline, mm, on a straight stretch clear of elbows.'),
    outlets: z.array(outlet).min(2).max(MAX_OUTLETS).describe('2 or 3 outlets leaving the trunk at the point, in distinct directions.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'split_duct_trunk', 'HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const hvac = getHvac(doc);
    const trunk = own(hvac.runs, params.runId);
    const spec = trunk === undefined ? undefined : own(hvac.specs, trunk.specId);
    if (trunk === undefined || spec === undefined)
      return refuse(doc, 'split_duct_trunk', 'HVC_RUN_UNKNOWN', `no duct run ${params.runId}`, [], ['runId']);
    const directions = params.outlets.map(leaving);
    for (let a = 0; a < directions.length; a++)
      for (let b = a + 1; b < directions.length; b++)
        if (
          angleBetweenDeg(directions[a] as ReturnType<typeof unitVector>, directions[b] as ReturnType<typeof unitVector>) <=
          SAME_DIRECTION_DEG
        )
          return refuse(
            doc,
            'split_duct_trunk',
            'HVC_ROUTE_INVALID',
            `outlets ${a} and ${b} leave in the same direction`,
            [],
            [`outlets.${b}.legs`],
          );
    const fitting = fittingOf(spec, ['tee', 'takeoff'], trunk.shape);
    if (fitting === undefined)
      return refuse(
        doc,
        'split_duct_trunk',
        'HVC_NO_FITTING',
        `spec ${spec.id} has no tee / takeoff row for ${trunk.shape} ducts`,
        [spec.id],
        ['runId'],
      );
    let working = doc;
    const made: Array<{ runId: string; direction: ReturnType<typeof unitVector>; shape: DuctShape }> = [];
    const affected: string[] = [];
    for (const [k, item] of params.outlets.entries()) {
      const shape = item.shape ?? trunk.shape;
      const result = execute(
        working,
        'route_duct',
        {
          systemId: trunk.systemId,
          specId: trunk.specId,
          shape,
          size: item.size ?? 'auto',
          from: { run: trunk.id, atMm: params.atMm },
          legs: item.legs,
          ...(item.insulationId === undefined ? {} : { insulationId: item.insulationId }),
          ...(item.liningId === undefined ? {} : { liningId: item.liningId }),
        },
        ctx,
      );
      if (result.rejected === true)
        return refuse(
          doc,
          'split_duct_trunk',
          result.error?.code ?? 'HVC_ROUTE_INVALID',
          `outlet ${k}: ${result.summary.replace(/;? no-op\.$/, '')}`,
          [],
          [`outlets.${k}`],
        );
      working = result.document;
      made.push({ runId: result.affected[0] as string, direction: directions[k] as ReturnType<typeof unitVector>, shape });
      appendAll(affected, result.affected);
    }
    const ids = made.map((entry) => entry.runId);
    return {
      document: working,
      summary: `Divided trunk ${trunk.id} at ${+params.atMm.toFixed(3)} mm into ${made.length} outlet(s) ${ids.join(', ')} with ${made.length} spec ${fitting.type} fitting(s), one per outlet (the spec has no single division / cross row) (system ${trunk.systemId}, spec ${spec.id}).`,
      affected: [...ids, ...affected.filter((id) => !ids.includes(id))],
      data: {
        trunkRunId: trunk.id,
        atMm: params.atMm,
        systemId: trunk.systemId,
        specId: spec.id,
        fitting: fitting.type,
        fittings: made.length,
        outlets: made.map((entry) => ({ runId: entry.runId, direction: entry.direction, shape: entry.shape })),
      },
    };
  },
});
