// Tier geometries of a component child shared by every instance array drawing it (reference counted). A site's tree belt is nine arrays of
// three tree components: built per array, each 500k-triangle tree was triangulated, bounded and uploaded to the GPU nine times, the uploads
// landing mid-zoom when members reached the full tier. Bounds are computed here, at build time, not by the renderer on first draw.

import * as THREE from 'three';
import { solidTriangles } from '@core/geometry/solidTriangles';
import type { Entity } from '@core/model/types';
import { buildTriangleSoupGeometry } from '../entities/meshSolidGeometry';
import { buildBoxGeometry, buildCoarseGeometry } from '../componentBatch/componentLodGeometry';

export interface ChildGeometry {
  readonly full: THREE.BufferGeometry;
  readonly coarse: THREE.BufferGeometry | undefined;
  readonly box: THREE.BufferGeometry;
}

interface Shared {
  readonly geometry: ChildGeometry;
  refs: number;
}

const byChild = new WeakMap<Entity, Shared>();

function bounded(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** The tier geometries of `child` (the same objects for every caller holding it); pair with `releaseChildGeometry`. */
export function acquireChildGeometry(child: Entity): ChildGeometry {
  let shared = byChild.get(child);
  if (shared === undefined) {
    const full = bounded(buildTriangleSoupGeometry(solidTriangles(child)) ?? new THREE.BufferGeometry());
    const coarse = buildCoarseGeometry(child);
    shared = {
      geometry: { full, coarse: coarse === undefined ? undefined : bounded(coarse), box: bounded(buildBoxGeometry(full)) },
      refs: 0,
    };
    byChild.set(child, shared);
  }
  shared.refs += 1;
  return shared.geometry;
}

/** Drops one hold of `child`'s geometries; the last one disposes them. */
export function releaseChildGeometry(child: Entity): void {
  const shared = byChild.get(child);
  if (shared === undefined) return;
  shared.refs -= 1;
  if (shared.refs > 0) return;
  byChild.delete(child);
  for (const geometry of [shared.geometry.full, shared.geometry.coarse, shared.geometry.box]) geometry?.dispose();
}
