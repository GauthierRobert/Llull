/**
 * Evaluated bodies of a drawing as flat typed arrays: the world triangles of an entity (9 numbers per triangle) with their extent, cached per entity record (an unchanged entity keeps
 * its identity across commands, so a refresh of many drawings tessellates each body once). Instances depend on their component and are not cached.
 */

// @invariant display-mesh: drawing outlines are edges of the evaluated display triangles by design (a drawing is a picture; the content hash covers the stored entity records, not the facets)

import { entityToTriangles } from '@core/geometry/entityTriangles';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { own } from '../shared/own';

export interface EntityMesh {
  /** x, y, z of the three corners of each triangle, one after the other. */
  readonly positions: Float64Array;
  readonly triangles: number;
  readonly min: Vec3;
  readonly max: Vec3;
}

type EntityRecord = CadDocument['entities'][string];

const cache = new WeakMap<object, EntityMesh | null>();

function build(doc: CadDocument, entity: EntityRecord): EntityMesh | null {
  const triangles = entityToTriangles(entity, doc);
  if (triangles.length === 0) return null;
  const positions = new Float64Array(triangles.length * 9);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let at = 0;
  for (const triangle of triangles)
    for (const point of triangle)
      for (const k of [0, 1, 2] as const) {
        const value = point[k];
        positions[at++] = value;
        if (value < min[k]) min[k] = value;
        if (value > max[k]) max[k] = value;
      }
  return { positions, triangles: triangles.length, min, max };
}

/** The mesh of entity `id`, or null when it does not exist or has no triangles. */
export function entityMesh(doc: CadDocument, id: string): EntityMesh | null {
  const entity = own(doc.entities, id);
  if (entity === undefined) return null;
  if (entity.kind === 'instance') return build(doc, entity);
  if (cache.has(entity)) return cache.get(entity) ?? null;
  const made = build(doc, entity);
  cache.set(entity, made);
  return made;
}
