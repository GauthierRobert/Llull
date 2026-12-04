// Reads and writes the camera + orbit target as one WORLD-space pose (render space + renderOrigin), so a floating-origin rebase between
// two frames of a gesture is harmless. Every camera driver of the CAD navigation (gestures, keys, focus glide) goes through it.

import type * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '@ui/store';
import type { CameraPose } from './cadNavigationMath';

type Vec3 = [number, number, number];

export interface CameraPoseAccess {
  /** Render-space point to world. */
  toWorld(v: THREE.Vector3): Vec3;
  pose(): CameraPose;
  /** Moves camera + target, keeps +Z up, updates the controls and asks for a frame. */
  apply(next: CameraPose): void;
}

export function cameraPoseAccess(camera: THREE.Camera, orbit: OrbitControlsImpl, invalidate: () => void): CameraPoseAccess {
  const origin = (): readonly [number, number, number] => useStore.getState().renderOrigin;
  const toWorld = (v: THREE.Vector3): Vec3 => {
    const o = origin();
    return [v.x + o[0], v.y + o[1], v.z + o[2]];
  };
  return {
    toWorld,
    pose: () => ({ position: toWorld(camera.position), target: toWorld(orbit.target) }),
    apply: (next) => {
      const o = origin();
      camera.position.set(next.position[0] - o[0], next.position[1] - o[1], next.position[2] - o[2]);
      orbit.target.set(next.target[0] - o[0], next.target[1] - o[1], next.target[2] - o[2]);
      camera.up.set(0, 0, 1);
      camera.lookAt(orbit.target);
      orbit.update();
      invalidate();
    },
  };
}
