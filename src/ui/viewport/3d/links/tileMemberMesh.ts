// Applies the hidden members of a tiled link to one resident tile mesh (RV1 §5f). The tile keeps ONE index attribute at full capacity: the
// compacted list (`compactHiddenTriangles`) is written into it in place, uploaded with `needsUpdate` and shown through `drawRange`, so no GPU
// buffer is replaced (nothing leaks per toggle); the BVH is rebuilt over the draw range so a click passes through hidden parts. The rebuild is
// the cost (~23 ms per 65k-triangle tile), so the renderer applies at most a few drawn tiles per frame. A copy of the full index list is kept
// only once a tile has been hidden into (not counted in `tileGpuBytes`).

import type * as THREE from 'three';
import { compactHiddenTriangles } from './tileMembers';

/** What a tile mesh needs to re-apply hiding: the array its index attribute is built on, its member channel and the key of the hidden set it shows. */
export interface TileMemberSource {
  /** The array of the mesh's index attribute (rewritten in place by hiding). */
  readonly indices: Uint32Array;
  readonly members: Uint32Array | undefined;
  appliedKey: string;
  /** The full, unhidden index list; made on the first hide, undefined while the attribute still holds it. */
  original?: Uint32Array;
  /** Index values currently drawn. */
  shown: number;
}

/** Applies `hidden` (identified by `key`); returns whether it paid for a BVH rebuild (the caller caps those per frame). */
export function applyHiddenMembers(mesh: THREE.Mesh, source: TileMemberSource, hidden: ReadonlySet<number>, key: string): boolean {
  const full = source.original ?? source.indices;
  let kept = full.length;
  if (source.members !== undefined && hidden.size > 0) {
    kept = 0;
    for (let t = 0; t < full.length; t += 3) if (!hidden.has(source.members[full[t] ?? 0] ?? -1)) kept += 3;
  }
  if (kept === full.length && source.shown === full.length) {
    // nothing hidden here and nothing hidden before: the attribute already holds the full list
    source.appliedKey = key;
    return false;
  }
  source.appliedKey = key;
  const geometry = mesh.geometry;
  geometry.disposeBoundsTree();
  if (source.original === undefined) source.original = source.indices.slice();
  source.shown = compactHiddenTriangles(source.original, source.members, hidden, source.indices);
  const index = geometry.index;
  if (index !== null) index.needsUpdate = true;
  geometry.setDrawRange(0, source.shown);
  mesh.visible = source.shown > 0;
  if (source.shown > 0) geometry.computeBoundsTree();
  return true;
}
