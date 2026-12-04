// The nearest drawn model surface along a ray, for the camera gestures (pivot, zoom anchor, pan grab, double-click focus). Faster than
// `raycaster.intersectObject(root, true)` on a big plant: hidden subtrees and editing helpers are skipped whole instead of tested and
// filtered, lines / points (edges, markers: an O(segments) test each) are never tested, BVH meshes stop at their first hit, and nothing
// is sorted. UI only, read-only.

import type * as THREE from 'three';
import { hasActiveClipPlanes, isClippedAway } from '../review/activeClipPlanes';
import { isModelSurface } from './navigationPointer';

const scratchHits: THREE.Intersection[] = [];

function visit(object: THREE.Object3D, raycaster: THREE.Raycaster, best: { hit: THREE.Intersection | null }): void {
  if (!object.visible || object.userData['captureExclude'] === true) return;
  const mesh = object as THREE.Mesh;
  if (mesh.isMesh === true && raycaster.layers.test(object.layers)) {
    scratchHits.length = 0;
    mesh.raycast(raycaster, scratchHits);
    for (const hit of scratchHits) {
      if ((best.hit === null || hit.distance < best.hit.distance) && isModelSurface(hit) && !isClippedAway(hit.point)) best.hit = hit;
    }
  }
  for (const child of object.children) visit(child, raycaster, best);
}

/** Nearest hit on drawn model geometry under `root` (in render space), or null. The raycaster must already be aimed. */
export function pickModelSurface(root: THREE.Object3D, raycaster: THREE.Raycaster): THREE.Intersection | null {
  if (!isVisibleChain(root.parent)) return null;
  const best: { hit: THREE.Intersection | null } = { hit: null };
  const firstHitOnly = raycaster.firstHitOnly === true;
  // A clipped-away first hit would hide the one behind it: with a section active, BVH meshes return every hit.
  raycaster.firstHitOnly = !hasActiveClipPlanes();
  try {
    visit(root, raycaster, best);
  } finally {
    raycaster.firstHitOnly = firstHitOnly;
  }
  return best.hit;
}

function isVisibleChain(object: THREE.Object3D | null): boolean {
  for (let node = object; node !== null; node = node.parent) if (!node.visible) return false;
  return true;
}
