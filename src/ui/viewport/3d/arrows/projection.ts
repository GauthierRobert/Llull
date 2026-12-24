// Screen <-> scene helpers of the handles, in render space (the space three.js draws in).

import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import type { Point2 } from './gizmoMath';

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

const scratch = new THREE.Vector3();
const ndc = new THREE.Vector2();
const raycaster = new THREE.Raycaster();

export function toScreen(point: THREE.Vector3, camera: THREE.Camera, size: ScreenSize): Point2 {
  scratch.copy(point).project(camera);
  return [(scratch.x * 0.5 + 0.5) * size.width, (-scratch.y * 0.5 + 0.5) * size.height];
}

export function rayThrough(x: number, y: number, camera: THREE.Camera, size: ScreenSize): { origin: Vec3; direction: Vec3 } {
  ndc.set((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const { origin, direction } = raycaster.ray;
  return { origin: [origin.x, origin.y, origin.z], direction: [direction.x, direction.y, direction.z] };
}

/** Unit direction from the camera towards `point` (its forward axis when orthographic). */
export function viewDirection(point: THREE.Vector3, camera: THREE.Camera): Vec3 {
  const view =
    camera instanceof THREE.OrthographicCamera ? camera.getWorldDirection(scratch) : scratch.copy(point).sub(camera.position).normalize();
  return [view.x, view.y, view.z];
}
