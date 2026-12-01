/**
 * Query commands — read-only document inspection that returns structured data.
 *
 * These commands never mutate the document. They return the unchanged doc, `affected:[]`, a factual `summary`, and structured results in
 * `data`. Designed so AI agents (CLI) can filter and locate entities by meaning rather than juggling generated ids.
 */

import { SCENE_KINDS } from '../../model/sceneKinds';
import { type CadDocument, type Entity, type EntityKind, SHAPE2D_KINDS, SOLID_KINDS } from '../../model/types';
import { CURVE_KINDS } from '../../model/curveKinds';
import type { CommandResult } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { failer, report } from '../noop';
import { entityOfKind } from '../entity/entityOfKind';
import { orderedEntities } from '../entity/entityOps';
import { POINT_3D } from './measureDistanceAngle';
import { boundsCenter, boundsOverlap, entityBoundsInDoc } from '../../geometry/bounds';
import { type BoundsReader, createBoundsReader } from '../../geometry/kernelBounds';
import { withBoundsFallback } from '../boundsFallback';
import type { Bounds } from '../../geometry/bounds';
import { distanceSq3 } from '../../lib/vec3';

/** Every entity kind a `kind` filter can name. */
const FILTERABLE_KINDS = [...SOLID_KINDS, ...SHAPE2D_KINDS, ...CURVE_KINDS, ...SCENE_KINDS, 'instance'] as const;

/** A compact descriptor of one matched entity, safe to return in `data`. */
interface EntityMatch {
  id: string;
  kind: EntityKind;
  layerId: string;
  name?: string;
  tags?: readonly string[];
}

interface FindEntitiesResult {
  matches: EntityMatch[];
  count: number;
}

type Corner = readonly [number, number, number];

const axes = [0, 1, 2] as const;

/** True when AABB `b` is fully inside `[qMin, qMax]`. */
const insideAabb = (b: Bounds, qMin: Corner, qMax: Corner): boolean => axes.every((i) => b.min[i] >= qMin[i] && b.max[i] <= qMax[i]);

const isInverted = (min: Corner, max: Corner): boolean => axes.some((i) => min[i] > max[i]);

const findEntitiesParams = z.object({
  kind: z
    .enum(FILTERABLE_KINDS)
    .optional()
    .describe(`Filter by entity kind. One of: ${FILTERABLE_KINDS.map((kind) => `"${kind}"`).join(', ')}. ` + 'Omit to match all kinds.'),
  layerId: z
    .string()
    .optional()
    .describe('Filter by layer id. Only entities assigned to this layer are returned. Omit to match all layers.'),
  name: z
    .string()
    .optional()
    .describe(
      'Filter by entity name. By default performs a case-insensitive substring match. ' +
        'Set nameExact:true for a case-sensitive exact match. Omit to match all names.',
    ),
  nameExact: z
    .boolean()
    .optional()
    .describe('When true, the name filter requires an exact case-sensitive match instead of a substring match. Default: false.'),
  tag: z
    .string()
    .optional()
    .describe('Filter to entities that have this exact tag string in their tags array. Omit to match all entities regardless of tags.'),
  bboxMin: vec3(
    'World-space minimum corner [x, y, z] of a bounding box filter. Must be provided together with bboxMax. ' +
      'Only entities whose world-space AABB overlaps this box are returned.',
  ).optional(),
  bboxMax: vec3(
    'World-space maximum corner [x, y, z] of a bounding box filter. Must be provided together with bboxMin. ' +
      'Only entities whose world-space AABB overlaps this box are returned.',
  ).optional(),
  nearPoint: z
    .object({
      point: vec3('World-space origin [x, y, z] of the proximity search.'),
      radius: z.number().describe('Maximum distance from point to entity centroid. Must be > 0.'),
    })
    .optional()
    .describe(
      'Spatial filter: return only entities whose bbox centroid is within `radius` units (3D euclidean) of `point`. ' +
        'Provide as { "point": [x, y, z], "radius": number }. radius must be > 0.',
    ),
  insideBBox: z
    .tuple([POINT_3D, POINT_3D])
    .optional()
    .describe(
      'Spatial filter: return only entities whose world-space AABB is FULLY inside the given box. ' +
        'Provide as [[minX,minY,minZ],[maxX,maxY,maxZ]]. min must be <= max on every axis.',
    ),
  overlapsBBox: z
    .tuple([POINT_3D, POINT_3D])
    .optional()
    .describe(
      'Spatial filter: return only entities whose world-space AABB INTERSECTS the given box. ' +
        'Provide as [[minX,minY,minZ],[maxX,maxY,maxZ]]. min must be <= max on every axis.',
    ),
  touchingId: z
    .string()
    .optional()
    .describe(
      'Spatial filter: return entities whose world-space AABB overlaps the AABB of the entity with this id. ' +
        'The reference entity itself is excluded from results. The id must exist in the document.',
    ),
  nameFuzzy: z
    .string()
    .optional()
    .describe(
      'Fuzzy name filter: case-insensitive substring match on entity name. ' +
        'Matches any entity whose name contains this string. Omit to skip this filter.',
    ),
  tagFuzzy: z
    .string()
    .optional()
    .describe(
      "Fuzzy tag filter: case-insensitive substring match on any tag in the entity's tags array. " +
        'Matches if ANY tag contains this substring. Omit to skip this filter.',
    ),
});

type FindParams = z.infer<typeof findEntitiesParams>;

/** The first refusal message of the filter arguments, or null when they are usable. */
function filterError(params: FindParams): string | null {
  const { bboxMin, bboxMax, nearPoint, insideBBox, overlapsBBox } = params;
  if ((bboxMin === undefined) !== (bboxMax === undefined)) return 'bboxMin and bboxMax must both be provided or both omitted';
  if (nearPoint !== undefined && nearPoint.radius <= 0) return 'nearPoint.radius must be a finite number > 0';
  if (insideBBox !== undefined && isInverted(insideBBox[0], insideBBox[1])) return 'insideBBox min must be <= max on every axis';
  if (overlapsBBox !== undefined && isInverted(overlapsBBox[0], overlapsBBox[1])) return 'overlapsBBox min must be <= max on every axis';
  return null;
}

interface Filters {
  readonly params: FindParams;
  readonly nameLc: string | undefined;
  readonly nameFuzzyLc: string | undefined;
  readonly tagFuzzyLc: string | undefined;
  readonly nearRadiusSq: number;
  readonly touchingBounds: Bounds | null;
  readonly reader: BoundsReader;
}

/** The name, tag, kind and layer filters (no geometry). */
function passesMetadata(e: Entity, f: Filters): boolean {
  const { kind, layerId, name, nameExact = false, tag, touchingId } = f.params;
  if (kind !== undefined && e.kind !== kind) return false;
  if (layerId !== undefined && e.layerId !== layerId) return false;
  if (name !== undefined) {
    if (e.name === undefined) return false;
    if (nameExact ? e.name !== name : !e.name.toLowerCase().includes(f.nameLc ?? '')) return false;
  }
  if (tag !== undefined && !e.tags?.includes(tag)) return false;
  const { nameFuzzyLc, tagFuzzyLc } = f;
  if (nameFuzzyLc !== undefined && !e.name?.toLowerCase().includes(nameFuzzyLc)) return false;
  if (tagFuzzyLc !== undefined && !e.tags?.some((t) => t.toLowerCase().includes(tagFuzzyLc))) return false;
  if (touchingId !== undefined && e.id === touchingId) return false;
  return true;
}

/**
 * The bounding-box, proximity and touching filters. A kernel-backed entity whose unrotated analytic / mesh box already overlaps every overlap-type
 * filter passes without the kernel: that box lies inside its exact box (tessellation and closed forms stay within the shape, up to a fitted sweep's `fitTolerance`), so the exact box
 * overlaps too. Rotated (corner estimate, a superset) boxes, instances and the center / containment filters read the reader.
 */
function passesSpatial(doc: CadDocument, e: Entity, f: Filters): boolean {
  const { bboxMin, bboxMax, nearPoint, insideBBox, overlapsBBox } = f.params;
  const { touchingBounds } = f;
  const needsBounds = bboxMin || nearPoint || insideBBox || overlapsBBox || touchingBounds;
  if (!needsBounds) return true;
  const overlapOnly = !nearPoint && !insideBBox;
  if (overlapOnly && e.kind !== 'instance') {
    const coarse = entityBoundsInDoc(doc, e);
    if (
      coarse.oriented !== true &&
      (!(bboxMin && bboxMax) || boundsOverlap(coarse, { min: bboxMin, max: bboxMax })) &&
      (!overlapsBBox || boundsOverlap(coarse, { min: overlapsBBox[0], max: overlapsBBox[1] })) &&
      (!touchingBounds || boundsOverlap(coarse, touchingBounds))
    )
      return true;
  }
  const b = f.reader.read(e).bounds;
  if (bboxMin && bboxMax && !boundsOverlap(b, { min: bboxMin, max: bboxMax })) return false;
  if (nearPoint && distanceSq3(boundsCenter(b), nearPoint.point) > f.nearRadiusSq) return false;
  if (insideBBox && !insideAabb(b, insideBBox[0], insideBBox[1])) return false;
  if (overlapsBBox && !boundsOverlap(b, { min: overlapsBBox[0], max: overlapsBBox[1] })) return false;
  if (touchingBounds && !boundsOverlap(b, touchingBounds)) return false;
  return true;
}

function describeFilters(params: FindParams): string {
  const {
    kind,
    layerId,
    name,
    nameExact = false,
    tag,
    bboxMin,
    nearPoint,
    insideBBox,
    overlapsBBox,
    touchingId,
    nameFuzzy,
    tagFuzzy,
  } = params;
  const filterParts: string[] = [];
  if (kind !== undefined) filterParts.push(`kind=${kind}`);
  if (layerId !== undefined) filterParts.push(`layerId=${layerId}`);
  if (name !== undefined) filterParts.push(`name${nameExact ? '==' : '~'}"${name}"`);
  if (tag !== undefined) filterParts.push(`tag="${tag}"`);
  if (bboxMin !== undefined) filterParts.push('bbox');
  if (nearPoint !== undefined) filterParts.push(`nearPoint(r=${nearPoint.radius})`);
  if (insideBBox !== undefined) filterParts.push('insideBBox');
  if (overlapsBBox !== undefined) filterParts.push('overlapsBBox');
  if (touchingId !== undefined) filterParts.push(`touching="${touchingId}"`);
  if (nameFuzzy !== undefined) filterParts.push(`nameFuzzy~"${nameFuzzy}"`);
  if (tagFuzzy !== undefined) filterParts.push(`tagFuzzy~"${tagFuzzy}"`);
  return filterParts.length > 0 ? ` [${filterParts.join(', ')}]` : '';
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data is FindEntitiesResult; document === input doc
 * @failure invalid bbox (bboxMin without bboxMax or vice-versa) -> no-op, affected:[]
 * @failure nearPoint.radius <= 0 -> no-op, affected:[]
 * @failure nearPoint.point not a 3-array of finite numbers -> no-op, affected:[]
 * @failure insideBBox/overlapsBBox min > max on any axis -> no-op, affected:[]
 * @failure touchingId missing from document -> no-op, affected:[]
 * @invariant kernel-optional: bbox / nearPoint / touching filters read the kernel's tight box of a kernel-backed entity (createBoundsReader; an instance by the merge of its children's), else the mesh / analytic box; the kernel is not consulted when no spatial filter is given or the unrotated mesh box already overlaps; a part the kernel does not answer for is listed in data.boundsFallback
 */
export const findEntities = defineCommand({
  name: 'find_entities',
  annotations: { readOnly: true, kernelOptional: true },
  description:
    'Filter entities by any combination of: kind, layerId, name (exact or substring), tag (exact), ' +
    'bboxMin/bboxMax (legacy overlap), nearPoint (centroid within radius), insideBBox (AABB fully inside), ' +
    'overlapsBBox (AABB intersects), touchingId (bbox touches another entity), nameFuzzy (case-insensitive ' +
    'substring on name), tagFuzzy (case-insensitive substring on any tag). All supplied filters are AND-ed. ' +
    'Returns matched entity descriptors (id, kind, layerId, name, tags) in result.data. Does NOT modify the document. ' +
    "Bounds: uses the exact kernel's tight box of curved / kernel-backed solids when available, else the tessellated box (short by the chord error).",
  params: findEntitiesParams,
  run: (doc, params, ctx): CommandResult => {
    const { name, nearPoint, touchingId, nameFuzzy, tagFuzzy } = params;
    const fail = failer(doc, 'find_entities');
    const error = filterError(params);
    if (error !== null) return fail(error);
    const touchingRef = touchingId !== undefined ? entityOfKind(doc, touchingId) : undefined;
    if (typeof touchingRef === 'string') return fail(`touchingId: ${touchingRef}`);
    const reader = createBoundsReader(doc, ctx?.kernel);
    const filters: Filters = {
      reader,
      params,
      nameLc: name?.toLowerCase(),
      nameFuzzyLc: nameFuzzy?.toLowerCase(),
      tagFuzzyLc: tagFuzzy?.toLowerCase(),
      nearRadiusSq: nearPoint ? nearPoint.radius * nearPoint.radius : 0,
      touchingBounds: touchingRef ? reader.read(touchingRef).bounds : null,
    };
    const matches: EntityMatch[] = [];
    for (const e of orderedEntities(doc)) {
      if (!passesMetadata(e, filters) || !passesSpatial(doc, e, filters)) continue;
      matches.push({
        id: e.id,
        kind: e.kind,
        layerId: e.layerId,
        ...(e.name !== undefined ? { name: e.name } : {}),
        ...(e.tags !== undefined ? { tags: e.tags } : {}),
      });
    }
    const filterDesc = describeFilters(params);
    const result: FindEntitiesResult = { matches, count: matches.length };
    const spatial = params.bboxMin || nearPoint || params.insideBBox || params.overlapsBBox || touchingRef;
    const answered = withBoundsFallback(
      report(
        doc,
        `find_entities${filterDesc}: ${matches.length} match${matches.length === 1 ? '' : 'es'} (of ${doc.order.length} total).`,
        result,
      ),
      reader.fallbackIds(),
      false,
    );
    return spatial ? answered : { ...answered, provenance: { kernel: 'none', exactRequested: false } };
  },
});
