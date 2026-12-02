/** Keep-in / keep-out regions of a mesh study as element masks (UNSTRUCTURED_SPEC D8): box / entity: an element is inside when its centroid is; target: see `targetMask`. */

// @invariant display-mesh: an `entity` region reads the stored triangles of the solid (chord error at most max(0.1, 1e-3 x bounding-box diagonal) document units)
import type { TopologyRegion } from '@core/model/topology';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { pointsInsideMesh } from '@core/geometry/deform/containsPoints';
import { is3D, type CadDocument, type Vec3 } from '@core/model/types';
import type { MeshDomain } from './meshDomain';
import { get, pointAt } from './meshMath';
import { targetMask } from './meshTargetRegion';

/** Centroid of `element` in document units (mesh length / `lengthFactor`). */
const centroidOf = (domain: MeshDomain, element: number, lengthFactor: number): Vec3 => {
  const [x, y, z] = pointAt(domain.centroids, element);
  return [x / lengthFactor, y / lengthFactor, z / lengthFactor];
};

/** Elements of the design domain whose centroid satisfies `inside`. */
function centroidMask(domain: MeshDomain, lengthFactor: number, inside: (point: Vec3, element: number) => boolean): Uint8Array {
  const mask = new Uint8Array(domain.count);
  for (let element = 0; element < domain.count; element += 1)
    if (domain.inDesign[element] === 1 && inside(centroidOf(domain, element, lengthFactor), element)) mask[element] = 1;
  return mask;
}

function entityMask(doc: CadDocument, domain: MeshDomain, lengthFactor: number, entityId: string): Uint8Array | { readonly error: string } {
  const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
  if (entity === undefined || !is3D(entity)) return { error: `'${entityId}' is not an existing 3D solid` };
  const positions = entityToTriangles(entity, doc).flatMap((triangle) => triangle.flatMap((point) => [point[0], point[1], point[2]]));
  const indices = Array.from({ length: positions.length / 3 }, (_, index) => index);
  const points = new Map<number, Vec3>();
  for (let element = 0; element < domain.count; element += 1)
    if (domain.inDesign[element] === 1) points.set(element, centroidOf(domain, element, lengthFactor));
  const inside = new Set(pointsInsideMesh([...points.values()], positions, indices));
  return centroidMask(domain, lengthFactor, (_, element) => inside.has(points.get(element) as Vec3));
}

function regionMask(
  doc: CadDocument,
  domain: MeshDomain,
  lengthFactor: number,
  region: TopologyRegion,
  depthLayers: number,
): Uint8Array | { readonly error: string } {
  if (region.kind === 'box')
    return centroidMask(domain, lengthFactor, (p) =>
      [0, 1, 2].every((k) => get(p, k) >= get(region.min, k) && get(p, k) <= get(region.max, k)),
    );
  if (region.kind === 'target') return targetMask(doc, domain, lengthFactor, region.target, depthLayers);
  return entityMask(doc, domain, lengthFactor, region.entityId);
}

/**
 * Union mask and per-region element counts (a region with 0 is outside the design domain).
 * @failure an unmappable target region, an unknown / non-solid entity -> `{ error, index }`
 */
export function meshRegionMasks(
  doc: CadDocument,
  domain: MeshDomain,
  lengthFactor: number,
  regions: readonly TopologyRegion[],
  depthLayers = 1,
): { readonly mask: Uint8Array; readonly counts: readonly number[] } | { readonly error: string; readonly index: number } {
  const mask = new Uint8Array(domain.count);
  const counts: number[] = [];
  for (const [index, region] of regions.entries()) {
    const own = regionMask(doc, domain, lengthFactor, region, depthLayers);
    if ('error' in own) return { error: own.error, index };
    counts.push(own.reduce((sum, flag) => sum + flag, 0));
    own.forEach((flag, element) => {
      if (flag === 1) mask[element] = 1;
    });
  }
  return { mask, counts };
}
