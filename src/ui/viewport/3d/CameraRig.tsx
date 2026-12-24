// In-Canvas camera sync: document.camera → live camera/controls, plus adaptive near/far and damping settle.

import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '@ui/store';
import { driveCamera } from './cameraBridge';
import { clippingChanged, clippingRange } from './clippingRange';
import { useSceneBounds } from './useSceneBounds';

/** Spherical → eye, +Z up: polar 0 = above the target, π/2 = in its XY plane; azimuth from +Y toward +X. */
export function sphericalToCartesian(
  target: readonly [number, number, number],
  azimuth: number,
  polar: number,
  distance: number,
): [number, number, number] {
  const sinPolar = Math.sin(polar);
  return [
    target[0] + distance * sinPolar * Math.sin(azimuth),
    target[1] + distance * sinPolar * Math.cos(azimuth),
    target[2] + distance * Math.cos(polar),
  ];
}

/**
 * Applies `document.camera` (set_camera, fit_view) to the camera + OrbitControls. Orbit/zoom are never pushed back
 * (presentation only); the effect runs only on a new camera object, so unrelated store updates cannot loop.
 */
export function CameraReactor(): null {
  const { camera, controls, invalidate } = useThree();
  const docCamera = useStore((s) => s.document.camera);

  useEffect(() => {
    const orbit = controls as OrbitControlsImpl | null;
    if (!orbit) return;

    const eye = sphericalToCartesian(docCamera.target, docCamera.azimuth, docCamera.polar, docCamera.distance);
    driveCamera(camera, orbit, invalidate, eye, docCamera.target);
  }, [docCamera, camera, controls, invalidate]);

  return null;
}

/** Depth precision from mm parts to site scale: near / far follow the eye, the target and the model (clippingRange), re-projected past 10 %. */
export function AdaptiveClipping(): null {
  const { camera, controls } = useThree();
  const bounds = useSceneBounds();
  useFrame(() => {
    const target = (controls as OrbitControlsImpl | null)?.target;
    if (!target) return;
    const [x, y, z] = useStore.getState().renderOrigin;
    const eye = [camera.position.x + x, camera.position.y + y, camera.position.z + z] as const;
    const next = clippingRange(camera.position.distanceTo(target), eye, bounds);
    const perspective = camera as THREE.PerspectiveCamera;
    if (!clippingChanged(perspective, next)) return;
    perspective.near = next.near;
    perspective.far = next.far;
    perspective.updateProjectionMatrix();
  });
  return null;
}
