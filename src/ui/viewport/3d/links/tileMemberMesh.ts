// Applies the hidden members of a tiled link to one resident tile mesh (RV1 §5f): the geometry's index is swapped for the compacted list
// (`compactHiddenTriangles`) and its BVH rebuilt, so hidden members are neither drawn nor hit by a click. Done lazily, for drawn tiles
// only, when the hidden set differs from what the mesh last applied.

import * as THREE from 'three';
import { compactHiddenTriangles } from './tileMembers';

/** What a tile mesh needs to re-apply hiding: its full index list, its member channel and the key of the hidden set it shows. */
export interface TileMemberSource {
  readonly indices: Uint32Array;
  readonly members: Uint32Array | undefined;
  appliedKey: string;
}

export function applyHiddenMembers(mesh: THREE.Mesh, source: TileMemberSource, hidden: ReadonlySet<number>, key: string): void {
  if (source.appliedKey === key) return;
  source.appliedKey = key;
  const indices = compactHiddenTriangles(source.indices, source.members, hidden);
  const geometry = mesh.geometry;
  geometry.disposeBoundsTree();
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  mesh.visible = indices.length > 0;
  if (indices.length > 0) geometry.computeBoundsTree();
}
