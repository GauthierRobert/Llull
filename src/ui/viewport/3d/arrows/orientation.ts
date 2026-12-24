// Rotation taking the arrow system's +Y onto a direction.

import { useMemo } from 'react';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';

const UP = new THREE.Vector3(0, 1, 0);

export function alignToDirection(direction: Vec3): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(...direction).normalize());
}

export function useOrientation(direction: Vec3): THREE.Quaternion {
  const [x, y, z] = direction;
  return useMemo(() => alignToDirection([x, y, z]), [x, y, z]);
}
