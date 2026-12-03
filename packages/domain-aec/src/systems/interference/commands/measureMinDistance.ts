import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { resolveGeometryQueries } from '@core/geometry/geometryQueries';
import { refuseInterference } from '../codes';
import { bodyOf } from '../distance/bodies';
import { minDistance } from '../distance/minDistance';

const NAME = 'measure_min_distance';
const num = (value: number): number => +value.toFixed(6);

/**
 * @affects none (read-only)
 * @invariant the distance is the exact minimum between the clash bodies (boxes) or solid meshes: triangle-triangle closest points through the geometry query engine (native llull-bvh when installed, TypeScript BVH otherwise); 0 with a contact point when the bodies touch, cross or one lies inside the other
 * @failure unknown / geometry-less object -> MIN_OBJECT_UNKNOWN / MIN_NO_GEOMETRY; the same object twice -> MIN_SAME_OBJECT; a body above 2 000 000 triangles -> MIN_TOO_LARGE; document unchanged
 */
export const measureMinDistance = defineCommand({
  name: NAME,
  description:
    'Minimum distance between two plant / model objects (S3D Measure > Minimum Distance). a and b are an entity id, a building element id (equipment, pipe, tray, member ...), a plant tag or plant object id, or a routed run id (pipe, containment, duct). ' +
    'The distance is the exact minimum between their clash bodies (the oriented boxes of an element or run, the triangles of a solid entity): triangle-triangle closest points over a BVH, in document units. ' +
    'It is 0 when the bodies touch, cross or one lies inside the other; the closest point pair is still returned (a contact point twice). ' +
    'Returns data = { distance, unit, intersects, pointA, pointB, contained: "a_in_b" | "b_in_a" | null, containmentChecked, engine, a: { id, kind, label }, b: { id, kind, label } }. Read-only; compare with check_clashes (overlap) and measure_distance (centroids).',
  annotations: { readOnly: true, readsMeshTriangles: true },
  params: z.object({
    a: z.string().min(1).max(512).describe('First object: entity id, building element id, plant tag / plant object id, or run id.'),
    b: z.string().min(1).max(512).describe('Second object (a different one).'),
  }),
  run: (doc, { a, b }, ctx): CommandResult => {
    const first = bodyOf(doc, a);
    if (!first.ok) return refuseInterference(doc, NAME, first.code, first.message, [], ['a']);
    const second = bodyOf(doc, b);
    if (!second.ok) return refuseInterference(doc, NAME, second.code, second.message, [], ['b']);
    if (first.body.id === second.body.id)
      return refuseInterference(doc, NAME, 'MIN_SAME_OBJECT', `a and b are both ${first.body.id}`, [first.body.id], ['b']);
    const result = minDistance(resolveGeometryQueries(ctx?.geometryQueries), first.body, second.body);
    if (result === null) return refuseInterference(doc, NAME, 'MIN_NO_GEOMETRY', 'a body has no triangles', [], ['a']);
    const intersects = result.distance === 0;
    return {
      document: doc,
      summary: `${NAME}: ${first.body.label} to ${second.body.label} = ${num(result.distance)} ${doc.units}${
        intersects
          ? `, the bodies ${result.contained === null ? 'touch or cross' : result.contained === 'a_in_b' ? 'overlap (a inside b)' : 'overlap (b inside a)'}, contact at [${result.pointA.map(num).join(', ')}]`
          : `, closest points [${result.pointA.map(num).join(', ')}] and [${result.pointB.map(num).join(', ')}]`
      } (${result.engine}).`,
      affected: [],
      data: {
        distance: result.distance,
        unit: doc.units,
        intersects,
        pointA: result.pointA,
        pointB: result.pointB,
        contained: result.contained,
        containmentChecked: result.containmentChecked,
        engine: result.engine,
        a: { id: first.body.id, kind: first.body.kind, label: first.body.label },
        b: { id: second.body.id, kind: second.body.kind, label: second.body.label },
      },
    };
  },
});
