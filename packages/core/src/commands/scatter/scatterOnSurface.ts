/**
 * scatter_on_surface (RV1 RV-M8): dress a surface with a Component, placed by a seeded area-weighted sampler, as packed instance arrays (one per scale bucket).
 * @affects doc.instanceArrays (one array per non-empty scale bucket, affected: [], the arrays are not entities); a feature step (params are the small spec)
 * @invariant deterministic: same document, params and seed give bit-identical transforms (replay); world-space sampling of the surfaces' triangles, area-weighted;
 *   with minDistance no two points are closer (3D distance); a bucket's array has one uniform scale (the middle of its slice of scaleRange)
 * @invariant at most MAX_ARRAY_INSTANCES points over all buckets, refused before any table is allocated; Poisson-disk rejection tries at most min(30 candidates per requested point, 3,000,000 in total)
 * @invariant display-mesh: samples the viewport tessellation triangles of the surfaces (entityToTriangles), so points lie on the display mesh, within its chord error of the exact surface
 * @failure unknown / non-solid / empty surface, or no triangle within maxSlopeDeg -> SCATTER_NO_SURFACE; unknown or empty component -> SCATTER_COMPONENT_UNKNOWN; too many points -> SCATTER_LIMIT; bad count / density / seed / scale / layer -> SCATTER_PARAMS_INVALID; unchanged document
 * @failure fewer points than asked after rejection -> succeeds with warning SCATTER_UNDERFILLED
 */

import { DEFAULT_LAYER_ID } from '../../model/types';
import { MAX_ARRAY_INSTANCES } from '../../model/instanceArray';
import { entityToTriangles } from '../../geometry/entityTriangles';
import type { Triangle } from '../../geometry/triangles';
import { instanceLocalCorners } from '../../geometry/bounds';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { EXTRUSION_COLOR } from '../solids/shared';
import { packedInstanceArray } from '../instanceArray/packedArray';
import { scatterRejection } from './refusals';
import { bucketTables, scaleBuckets, type ScatterRotation } from './placement';
import { samplePoints, samplingSurface } from './surfaceSampler';

const MAX_SURFACES = 64;

export const scatterOnSurface = defineCommand({
  name: 'scatter_on_surface',
  annotations: { readsMeshTriangles: true },
  description:
    'Dress a surface with copies of a Component (trees, rocks, furniture) placed at seeded random points on the surfaces of 3D entities, as packed instance arrays ' +
    '(like add_instance_array: members are not entities, ids "<arrayId>#<index>"). Points are area-weighted over the triangles of the surfaces in world space; the same ' +
    'inputs and seed always give the same arrays. Give `count` OR `density` (points per square document unit; count = round(density x area)). `minDistance` keeps ' +
    'points at least that far apart (Poisson-disk rejection; fewer points than asked then warns SCATTER_UNDERFILLED; the work is capped at 3,000,000 candidate draws in total). `maxSlopeDeg` skips triangles whose normal is ' +
    'more than that angle from +Z (0..90: flat ground only up to vertical walls). `scaleRange` [min, max] gives each member a uniform scale; because an array stores one ' +
    'scale, members fall into `scaleBuckets` (default 4) equal slices and one array is created per non-empty bucket, scaled to its slice middle. `rotation`: ' +
    '"random_z" (default, turn about Z), "align_normal" (the Component\'s +Z on the surface normal, random turn about it) or "none". At most 4,000,000 points. ' +
    'Returns data.arrayIds, counts, scales, requested, placed, areaSquareUnits and warnings. Errors: SCATTER_NO_SURFACE, SCATTER_COMPONENT_UNKNOWN, SCATTER_LIMIT, SCATTER_PARAMS_INVALID.',
  params: z.object({
    surfaceIds: z
      .array(z.string())
      .min(1)
      .max(MAX_SURFACES)
      .describe(
        'Ids of the 3D entities to scatter on (meshed solids or instances; up to 64). Their triangles in world space are the surface.',
      ),
    componentId: z.string().describe('Id of the Component to place (create_component returns it in data).'),
    count: z.number().int().positive().optional().describe('Number of points to place. Give this OR density.'),
    density: z
      .number()
      .positive()
      .optional()
      .describe('Points per square document unit of eligible surface area; count = round(density x area), at least 1. Give this OR count.'),
    seed: z
      .number()
      .int()
      .min(0)
      .max(4294967295)
      .describe('Unsigned 32-bit seed of the generator: the same seed and inputs give the same arrays.'),
    minDistance: z.number().positive().optional().describe('Minimum distance between any two points (document units). Default: none.'),
    scaleRange: z
      .tuple([z.number().positive(), z.number().positive()])
      .optional()
      .describe('[min, max] uniform scale of the members, 0 < min <= max. Default: scale 1.'),
    scaleBuckets: z
      .number()
      .int()
      .min(1)
      .max(8)
      .optional()
      .describe('Number of scale slices (one array each), 1..8. Default 4 when scaleRange is given with min < max.'),
    rotation: z.enum(['random_z', 'align_normal', 'none']).optional().describe('"random_z" (default), "align_normal" or "none".'),
    maxSlopeDeg: z
      .number()
      .min(0)
      .max(90)
      .optional()
      .describe(
        'Skip triangles whose normal is more than this angle from +Z, 0..90 degrees (0: only exactly flat up-facing ground; 90: every triangle that does not face downward). Default: no limit (downward faces included).',
      ),
    layerId: z.string().optional().describe('Layer of the arrays. Default: the default layer.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      scatterRejection(doc, 'scatter_on_surface', code, message, ids, paths);
    if ((params.count === undefined) === (params.density === undefined))
      return fail('SCATTER_PARAMS_INVALID', 'give exactly one of count and density', [], ['count']);
    const { scaleRange } = params;
    if (scaleRange !== undefined && scaleRange[0] > scaleRange[1])
      return fail('SCATTER_PARAMS_INVALID', `scaleRange [${scaleRange.join(', ')}] needs min <= max`, [], ['scaleRange']);
    const layerId = params.layerId ?? DEFAULT_LAYER_ID;
    if (!Object.hasOwn(doc.layers, layerId)) return fail('SCATTER_PARAMS_INVALID', `layer '${layerId}' does not exist`, [], ['layerId']);
    if (!Object.hasOwn(doc.components, params.componentId))
      return fail('SCATTER_COMPONENT_UNKNOWN', `component '${params.componentId}' does not exist`, [params.componentId], ['componentId']);
    if (instanceLocalCorners(doc, params.componentId).length === 0)
      return fail('SCATTER_COMPONENT_UNKNOWN', `component '${params.componentId}' has no entities`, [params.componentId], ['componentId']);
    const triangles: Triangle[] = [];
    const bad: string[] = [];
    for (const id of params.surfaceIds) {
      const entity = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
      const own = entity === undefined ? [] : entityToTriangles(entity, doc);
      if (own.length === 0) bad.push(id);
      else for (const triangle of own) triangles.push(triangle);
    }
    if (bad.length > 0)
      return fail('SCATTER_NO_SURFACE', `no mesh surface in: ${bad.join(', ')} (missing, 2D or empty)`, bad, ['surfaceIds']);
    const surface = samplingSurface(triangles, params.maxSlopeDeg);
    if (surface.triangles.length === 0)
      return fail(
        'SCATTER_NO_SURFACE',
        `no triangle of the surfaces faces within ${params.maxSlopeDeg ?? 180} degrees of +Z`,
        [],
        ['maxSlopeDeg'],
      );
    const requested = params.count ?? Math.round((params.density ?? 0) * surface.totalArea);
    if (!Number.isSafeInteger(requested) || requested > MAX_ARRAY_INSTANCES)
      return fail('SCATTER_LIMIT', `${requested} points exceed the limit of ${MAX_ARRAY_INSTANCES}`, [], ['count']);
    if (requested < 1)
      return fail('SCATTER_PARAMS_INVALID', `density x area (${+surface.totalArea.toPrecision(6)}) rounds to 0 points`, [], ['density']);
    const points = samplePoints(surface, requested, params.seed, params.minDistance);
    const buckets = scaleBuckets(scaleRange, params.scaleBuckets);
    const tables = bucketTables(points, (params.rotation ?? 'random_z') as ScatterRotation, buckets);
    if (!tables.every((table) => table.every(Number.isFinite)))
      return fail('SCATTER_NO_SURFACE', 'the surfaces hold non-finite coordinates', [], ['surfaceIds']);
    const arrays = tables.flatMap((table, bucket) =>
      table.length === 0
        ? []
        : [
            packedInstanceArray({
              name: `${params.componentId}_scatter${buckets.count > 1 ? `_${bucket + 1}` : ''}`,
              componentId: params.componentId,
              layerId,
              color: EXTRUSION_COLOR,
              ...(scaleRange === undefined
                ? {}
                : { scale: [buckets.scaleOf(bucket), buckets.scaleOf(bucket), buckets.scaleOf(bucket)] as const }),
              table,
            }),
          ],
    );
    const warnings =
      points.count < requested
        ? [
            {
              code: 'SCATTER_UNDERFILLED',
              message: `${points.count} of ${requested} points placed: ${points.attempts} candidates tried with minDistance ${params.minDistance ?? 0}`,
            },
          ]
        : [];
    const instanceArrays = { ...doc.instanceArrays, ...Object.fromEntries(arrays.map((array) => [array.id, array])) };
    const summary =
      `scatter_on_surface: placed ${points.count} of ${requested} '${params.componentId}' on ${params.surfaceIds.length} surface(s) (${+surface.totalArea.toPrecision(6)} square units) ` +
      `in ${arrays.length} array(s) ${arrays.map((array) => `${array.id} (${array.count})`).join(', ')}, seed ${params.seed}${warnings.length === 0 ? '' : `; warning ${warnings[0]?.code}`}.`;
    return {
      ...report({ ...doc, instanceArrays }, summary, {
        arrayIds: arrays.map((array) => array.id),
        counts: arrays.map((array) => array.count),
        scales: arrays.map((array) => array.scale?.[0] ?? 1),
        requested,
        placed: points.count,
        areaSquareUnits: surface.totalArea,
        warnings,
      }),
      affected: [],
    };
  },
});
