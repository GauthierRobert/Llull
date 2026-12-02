import type { CadDocument, Entity, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { nextId } from '../../lib/id';
import { coincidenceTolerance, distinctVertices, offsetSegment, miterJoin, resolvePolyline } from './geometry';
import { commitEntity } from '../entity/commitEntity';
import { referenceSuffix, withEntities, withoutEntities } from '../entity/entityOps';
import { newEntity } from '../entity/newEntity';
import { entityOfKind } from '../entity/entityOfKind';
import { changed, noop } from '../noop';
import { elementAt } from '../../lib/elementAt';
import { applyEulerXYZ } from '../../lib/eulerRotation';
import { add3 } from '../../lib/vec3';
import { len2, sub2 } from '../../lib/vec2';
import { brokenByDeleteNote, explodeRepoint, repointDimensionRefs } from '../draw2d/dimensionRemap';
import { applyToTargets, pickTargets, targetParams } from './batch';

/**
 * @affects removes 1 polyline, creates N line entities (N = number of segments of non-zero length)
 * @invariant source entity must be kind:'polyline' with >= 2 points; a zero-length segment (repeated vertex, closing point repeating the
 *   first) becomes no line and is named in the summary
 * @failure missing id / wrong kind / < 2 points / no segment of non-zero length -> no-op, affected:[]
 */
export const explodePolyline = defineCommand({
  name: 'explode_polyline',
  description:
    'Explode a polyline entity into individual line segments. Each consecutive pair of vertices becomes a separate line entity. ' +
    'If the polyline is closed, a final segment is added from the last point back to the first. ' +
    'A zero-length segment (a repeated vertex, or a closing point that repeats the first) yields no line and is named in the summary. ' +
    'The original polyline is removed. No-op if the entity is not a polyline, has fewer than 2 points or has no segment of non-zero length.',
  params: z.object({ id: z.string().describe('Id of the polyline entity to explode.') }),
  run: (doc, { id }): CommandResult => {
    const polyline = resolvePolyline(doc, 'explode_polyline', id);
    if ('summary' in polyline) return polyline;
    if (polyline.points.length < 2) return noop(doc, `explode_polyline: polyline ${id} has fewer than 2 points — nothing to explode.`);
    const ring = polyline.closed ? [...polyline.points, elementAt(polyline.points, 0)] : polyline.points;
    const tolerance = coincidenceTolerance(polyline.points);
    const segments = ring.slice(1).map((end, i): [Vec2, Vec2] => [elementAt(ring, i), end]);
    const degenerate = segments.flatMap(([start, end], i) => (len2(sub2(end, start)) <= tolerance ? [i] : []));
    if (degenerate.length === segments.length)
      return noop(doc, `explode_polyline: polyline ${id} has no segment of non-zero length — nothing to explode.`);
    const { document: baseDoc, prunedReferences } = withoutEntities(doc, new Set([id]));
    const { position, color, rotation, layerId } = polyline;
    const segmentLines = segments.map(([start, end], i) =>
      degenerate.includes(i) ? null : newEntity('line', nextId('line'), { start, end }, position, color, { rotation, layerId }),
    );
    const lines = segmentLines.filter((line): line is NonNullable<typeof line> => line !== null);
    const createdIds = lines.map((line) => line.id);
    const repointed = repointDimensionRefs(
      withEntities(baseDoc, lines),
      id,
      explodeRepoint(
        segmentLines.map((line) => line?.id ?? null),
        polyline.points.length,
      ),
    );
    const skipped =
      degenerate.length === 0 ? '' : ` Skipped ${degenerate.length} zero-length segment(s) (segment index ${degenerate.join(', ')}).`;
    const stillBroken = brokenByDeleteNote(repointed.document, new Set([id]));
    const followed =
      repointed.remapped.length === 0 ? '' : ` Dimension(s) ${repointed.remapped.join(', ')} now follow the new line segments.`;
    return changed(
      repointed.document,
      `Exploded polyline ${id} into ${createdIds.length} line(s): [${createdIds.join(', ')}].${skipped}${referenceSuffix(prunedReferences)}${followed}${stillBroken}`,
      [...createdIds, ...repointed.remapped, ...repointed.broken],
    );
  },
});

/**
 * @affects creates 1..N new entities (parallel copy of each source)
 * @invariant every source entity must be kind:'line'|'polyline'|'circle'|'rectangle'; multi-pick = partial success
 * @failure no source / missing id / unsupported kind / zero distance -> that source refused (all refused -> no-op, affected:[])
 *
 * Offset convention:
 *   Line/polyline: positive distance → offset to the LEFT of the direction of travel
 *   (start→end for a line; point[i]→point[i+1] for polyline segments).
 *   Circle: positive → larger concentric circle; negative → smaller (clamped to radius > 0).
 *   Rectangle: positive → expands all sides outward; negative → shrinks (clamped so each side > 0).
 */
export const offset2D = defineCommand({
  name: 'offset_2d',
  description:
    'Create a parallel-offset copy of a 2D shape at the given distance. ' +
    'Supported kinds: line (offset perpendicular to direction, positive=left of start→end), ' +
    'polyline (each segment offset then joined at miter intersections), circle (concentric: positive=larger, negative=smaller), ' +
    'rectangle (all sides expand/shrink: positive=outward, negative=inward). ' +
    'The original entity is unchanged; a new entity is added. Pass one source in id or several in ids (multi-pick: the same signed distance is applied to each, one new entity per source, refused sources skipped and named in the summary and data.results). ' +
    'No-op for unsupported kinds or if the resulting shape would be degenerate (e.g. negative circle radius).',
  params: z.object({
    ...targetParams('offset'),
    distances: z
      .array(z.number())
      .max(500)
      .optional()
      .describe(
        'Per-target signed distances, aligned with the merged target list (id first, then ids; duplicates dropped). Overrides distance for each ' +
          'target (use it when sources have different orientations, so each side is chosen separately). Its length must equal the number of targets, ' +
          'else the call is refused. A 0 entry refuses that target only.',
      ),
    distance: z
      .number()
      .optional()
      .describe(
        'Offset distance in work-plane units, applied to every target; optional only when distances is given (required otherwise). Positive = left of direction (line/polyline) or outward (circle/rectangle). Negative reverses the direction.',
      ),
  }),
  run: (doc, { id, ids, distance, distances }): CommandResult => {
    const targets = pickTargets(id, ids);
    if (distances !== undefined && distances.length !== targets.length)
      return noop(doc, `offset_2d: distances has ${distances.length} entries for ${targets.length} targets — lengths must match.`);
    if (distances === undefined && distance === undefined) return noop(doc, 'offset_2d: give distance (or distances, one per target).');
    return applyToTargets(doc, 'offset_2d', targets, (current, target, index) =>
      offsetOne(current, target, distances?.[index] ?? distance ?? 0),
    );
  },
});

function offsetOne(doc: CadDocument, id: string, distance: number): CommandResult {
  const entity = entityOfKind(doc, id);
  if (typeof entity === 'string') return noop(doc, `offset_2d: ${entity}.`);
  if (distance === 0) return noop(doc, `offset_2d: distance is 0 — no-op.`);
  const newId = nextId('offset');
  const base = { position: entity.position, rotation: entity.rotation, layerId: entity.layerId, color: entity.color };
  let offsetEntity: Entity;
  let summary: string;
  switch (entity.kind) {
    case 'line': {
      const [start, end] = offsetSegment(entity.start, entity.end, distance);
      offsetEntity = { ...base, id: newId, kind: 'line', start, end };
      summary = `Offset line ${id} by ${distance} → new line ${newId}.`;
      break;
    }
    case 'polyline': {
      const pts = distinctVertices(entity.points, entity.closed);
      if (pts.length < 2) return noop(doc, `offset_2d: polyline ${id} has fewer than 2 distinct points — no-op.`);
      const edgeCount = entity.closed ? pts.length : pts.length - 1;
      const segs = Array.from({ length: edgeCount }, (_, i) =>
        offsetSegment(elementAt(pts, i), elementAt(pts, (i + 1) % pts.length), distance),
      );
      const joins = (entity.closed ? segs : segs.slice(1)).map((seg, i) => {
        const prev = elementAt(segs, entity.closed ? (i - 1 + segs.length) % segs.length : i);
        return miterJoin(prev[0], prev[1], seg[0], seg[1]);
      });
      const points: Vec2[] = entity.closed ? joins : [elementAt(segs, 0)[0], ...joins, elementAt(segs, segs.length - 1)[1]];
      offsetEntity = { ...base, id: newId, kind: 'polyline', points, closed: entity.closed };
      summary = `Offset polyline ${id} by ${distance} → new polyline ${newId} (${points.length} points).`;
      break;
    }
    case 'circle': {
      const radius = entity.radius + distance;
      if (radius <= 0) return noop(doc, `offset_2d: resulting circle radius ${radius} <= 0 — no-op.`);
      offsetEntity = { ...base, id: newId, kind: 'circle', center: entity.center, radius };
      summary = `Offset circle ${id} by ${distance} → new circle ${newId} radius ${radius}.`;
      break;
    }
    case 'rectangle': {
      const width = entity.width + 2 * distance;
      const height = entity.height + 2 * distance;
      if (width <= 0 || height <= 0) return noop(doc, `offset_2d: resulting rectangle ${width}×${height} is degenerate — no-op.`);
      const shift = applyEulerXYZ([-distance, -distance, 0], [0, 0, 0], entity.rotation);
      offsetEntity = { ...base, id: newId, kind: 'rectangle', width, height, position: add3(entity.position, shift) };
      summary = `Offset rectangle ${id} by ${distance} → new rectangle ${newId} ${width}×${height}.`;
      break;
    }
    default:
      return noop(doc, `offset_2d: entity ${id} has unsupported kind '${entity.kind}'. Supported: line, polyline, circle, rectangle.`);
  }
  return commitEntity(doc, offsetEntity, summary);
}
