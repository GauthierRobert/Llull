// three.js adapter of screenScale: reads the live camera.

import * as THREE from 'three';
import { worldPerPixel } from './screenScale';

const view = new THREE.Vector3();

/** World units per CSS pixel at the render-space point `at`. */
export function pixelSizeAt(camera: THREE.Camera, at: THREE.Vector3, heightPx: number): number {
  const depth = view.copy(at).applyMatrix4(camera.matrixWorldInverse).z;
  if (camera instanceof THREE.OrthographicCamera) {
    return worldPerPixel({ fov: null, orthoHeight: camera.top - camera.bottom, zoom: camera.zoom }, depth, heightPx);
  }
  const perspective = camera as THREE.PerspectiveCamera;
  return worldPerPixel({ fov: perspective.fov, orthoHeight: 0, zoom: perspective.zoom }, depth, heightPx);
}
