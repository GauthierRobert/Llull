// Stand-in drawn (and picked) while a heavy mesh is built in the worker: the box around its vertices, in the mesh's own frame.

import * as THREE from 'three';
import type { MeshData } from '@core/model/types';

export function meshBoundsGeometry({ positions }: MeshData): THREE.BufferGeometry {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let i = 0; i + 2 < positions.length; i += 3) box.expandByPoint(point.fromArray(positions as number[], i));
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  return new THREE.BoxGeometry(size.x, size.y, size.z).translate(centre.x, centre.y, centre.z);
}
