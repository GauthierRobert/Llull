// The face of a study part under a pointer ray, as the plain record the set-up commands need. Pure over the picking helpers.

import type { Entity, Vec3 } from '@core/model/types';
import type { Triangle } from '@core/geometry/triangles';
import { add3, centroid3, cross3, distance3, len3, scale3, sub3 } from '@lib/vec3';
import type { PickedFace } from '@ui/viewModel/studies/pickedConditions';
import { pickFaceAt } from '@ui/viewModel/faceEdit/facePicking';
import { pickableTriangles } from '@ui/viewModel/faceEdit/faceTriangles';
import type { PickRay } from '@ui/viewModel/faceEdit/faceMesh';

const areaOf = ([a, b, c]: Triangle): number => len3(cross3(sub3(b, a), sub3(c, a))) / 2;

interface Facet {
  readonly triangle: Triangle;
  readonly area: number;
}

const contains = ({ triangle: [a, b, c], area }: Facet, p: Vec3): boolean =>
  areaOf([p, b, c]) + areaOf([a, p, c]) + areaOf([a, b, p]) <= area * (1 + 1e-6);

/**
 * A point well inside the face (a clicked one may sit on an edge the mesher reads as the neighbour): its centre, or the middle of its
 * largest facet when the centre is off the face (a ring, a cylinder).
 */
function innerPoint(facets: readonly Facet[], area: number): Vec3 | null {
  const [first, ...rest] = facets;
  if (first === undefined || area <= 0) return null;
  const centre = facets.reduce<Vec3>((sum, facet) => add3(sum, scale3(centroid3(facet.triangle), facet.area / area)), [0, 0, 0]);
  if (facets.some((facet) => contains(facet, centre))) return centre;
  return centroid3(rest.reduce((largest, facet) => (facet.area > largest.area ? facet : largest), first).triangle);
}

/** The nearest face of the parts under the ray; null on a miss. */
export function studyFaceAt(parts: readonly Entity[], ray: PickRay): PickedFace | null {
  let best: { face: PickedFace; distance: number } | null = null;
  for (const entity of parts) {
    const source = pickableTriangles(entity);
    const hit = pickFaceAt(source, ray);
    if (hit === null) continue;
    const distance = distance3(ray.origin, hit.pick.point);
    if (best !== null && distance >= best.distance) continue;
    const facets = hit.region.flatMap((index) => {
      const triangle = source.triangles[index];
      return triangle === undefined ? [] : [{ triangle, area: areaOf(triangle) }];
    });
    const area = facets.reduce((sum, facet) => sum + facet.area, 0);
    const point = innerPoint(facets, area) ?? hit.pick.point;
    best = { distance, face: { entityId: entity.id, point, normal: hit.pick.normal, area, region: hit.region } };
  }
  return best?.face ?? null;
}
