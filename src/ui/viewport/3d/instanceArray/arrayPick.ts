// Picking of the drawn members of an array: a ray-vs-bounding-sphere prefilter over the members of one tier mesh (linear for a small
// tier, a cached BVH at any larger size, see arrayPickIndex), then the exact triangle test (three-mesh-bvh accelerated `Mesh.raycast`)
// on the survivors. The tier geometry gets its triangle BVH on the first pick that reaches it: without one, a ray through a 500k-triangle
// tree member tested every triangle (hundreds of ms per wheel notch or hover over a tree belt).

import * as THREE from 'three';
import { isClippedAway } from '../review/activeClipPlanes';
import { createSlotFinder } from './arrayPickIndex';

const scratchMesh = new THREE.Mesh();
const scratchMatrix = new THREE.Matrix4();
const scratchInverse = new THREE.Matrix4();
const scratchRay = new THREE.Ray();
const scratchHits: THREE.Intersection[] = [];

/** `Object3D.raycast` of one tier's InstancedMesh; `hit.instanceId` is the slot, as for any InstancedMesh. */
export function memberRaycast(
  table: Float64Array,
  arrayCount: number,
  members: Uint32Array,
  radius: number,
): (this: THREE.InstancedMesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]) => void {
  const findSlots = createSlotFinder(table, arrayCount, members, radius);
  return function raycast(this: THREE.InstancedMesh, raycaster, intersects): void {
    if (members.length === 0 || this.count === 0) return;
    scratchInverse.copy(this.matrixWorld).invert();
    scratchRay.copy(raycaster.ray).applyMatrix4(scratchInverse);
    scratchMesh.geometry = this.geometry;
    scratchMesh.material = this.material;
    let indexed = this.geometry.boundsTree !== undefined;
    for (const slot of findSlots({
      origin: [scratchRay.origin.x, scratchRay.origin.y, scratchRay.origin.z],
      direction: [scratchRay.direction.x, scratchRay.direction.y, scratchRay.direction.z],
    })) {
      if (!indexed) {
        this.geometry.computeBoundsTree?.();
        indexed = true;
      }
      this.getMatrixAt(slot, scratchMatrix);
      scratchMesh.matrixWorld.multiplyMatrices(this.matrixWorld, scratchMatrix);
      scratchHits.length = 0;
      scratchMesh.raycast(raycaster, scratchHits);
      for (const hit of scratchHits) {
        if (isClippedAway(hit.point)) continue;
        hit.instanceId = slot;
        hit.object = this;
        intersects.push(hit);
      }
    }
  };
}
