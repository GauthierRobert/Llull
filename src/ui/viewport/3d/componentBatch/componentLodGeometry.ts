// Coarse geometries of a component child for the far LOD tiers, built in-process (no native sidecar): tier 1 is the core TS decimation of
// a mesh child, or for a mesh too big to decimate on this thread its O(n) vertex clustering (`lodMesh`), in the same frame as the full
// geometry (the coarse mesh goes through `solidTriangles` like the original); tier 2 is the bounding box of the full geometry.

import * as THREE from 'three';
import { decimateMesh } from '@core/geometry/mesh/decimate';
import { lodMesh } from '@core/geometry/mesh/lod';
import { solidTriangles } from '@core/geometry/solidTriangles';
import type { Entity, MeshData } from '@core/model/types';
import { buildTriangleSoupGeometry } from '../entities/meshSolidGeometry';

/** Meshes under this many triangles have nothing worth decimating. */
const DECIMATE_MIN_TRIANGLES = 512;
/**
 * Meshes above this many triangles are clustered instead of decimated: the TS decimation runs on the renderer's main thread at ~70 ms per
 * 1 000 triangles, so the 90k-510k triangle foliage of a site's tree arrays froze the window for minutes.
 */
export const DECIMATE_MAX_TRIANGLES = 20_000;
/** Tier 1 keeps this fraction of the triangles. */
const KEEP_FRACTION = 0.25;
/** A clustered tier 1 aims at this many triangles: tier 1 is drawn under 48 px, where a 500k-triangle tree and a 6k one look the same. */
const CLUSTER_TARGET_TRIANGLES = 6000;

/** True when `child` gets a tier-1 geometry (a mesh of at least DECIMATE_MIN_TRIANGLES triangles). */
export function hasCoarseTier(child: Entity): boolean {
  return child.kind === 'mesh' && child.mesh.indices.length / 3 >= DECIMATE_MIN_TRIANGLES;
}

/** Coarse meshes by full mesh: the arrays and batches of one component share its children's mesh objects, so each is coarsened once. */
const coarseByMesh = new WeakMap<object, MeshData | null>();

function coarseMesh(child: Extract<Entity, { kind: 'mesh' }>): MeshData | null {
  const cached = coarseByMesh.get(child.mesh);
  if (cached !== undefined) return cached;
  const before = Math.floor(child.mesh.indices.length / 3);
  let result: MeshData | null = null;
  try {
    if (before > DECIMATE_MAX_TRIANGLES) result = lodMesh(child.mesh, CLUSTER_TARGET_TRIANGLES);
    else result = decimateMesh(child.mesh, { targetTriangles: Math.floor(before * KEEP_FRACTION), preserveBoundary: true }).mesh;
  } catch {
    result = null;
  }
  if (result !== null && result.indices.length / 3 >= before) result = null;
  coarseByMesh.set(child.mesh, result);
  return result;
}

/** Tier-1 geometry of a mesh child (decimated, or clustered above DECIMATE_MAX_TRIANGLES); undefined when the child has no coarse tier,
 *  or coarsening fails or does not shrink it. */
export function buildCoarseGeometry(child: Entity): THREE.BufferGeometry | undefined {
  if (child.kind !== 'mesh' || !hasCoarseTier(child)) return undefined;
  const mesh = coarseMesh(child);
  return mesh === null ? undefined : (buildTriangleSoupGeometry(solidTriangles({ ...child, mesh })) ?? undefined);
}

/** Tier-2 box of the full geometry (12 triangles, same frame). */
export function buildBoxGeometry(full: THREE.BufferGeometry): THREE.BufferGeometry {
  full.computeBoundingBox();
  const box = full.boundingBox;
  if (box === null || box.isEmpty()) return new THREE.BufferGeometry();
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  return new THREE.BoxGeometry(size.x, size.y, size.z).translate(centre.x, centre.y, centre.z);
}
