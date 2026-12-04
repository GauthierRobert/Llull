// Per-frame floating-origin rebase (2D + 3D): past the threshold (in 3D it grows with the view distance, `rebaseThreshold`), camera +
// target shift with the entity group and `renderOrigin` updates once. Needs `makeDefault` controls; camera drivers must invalidate() + controls.update().

import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '@ui/store';
import { rebaseThreshold, shouldRebase, snapOriginToTarget } from './3d/floatingOrigin';

export function RenderOriginSyncer(): null {
  const { camera, controls } = useThree();

  useFrame(() => {
    const orbit = controls as OrbitControlsImpl | null;
    if (!orbit?.target) return;
    // Per frame: the store updates synchronously, so the next frame sees a rebase.
    const { renderOrigin: origin, setRenderOrigin } = useStore.getState();
    const worldTarget: [number, number, number] = [orbit.target.x + origin[0], orbit.target.y + origin[1], orbit.target.z + origin[2]];
    // An orthographic (2D) view's detail follows its zoom, not the camera distance: it keeps the fixed floor.
    const viewDistance = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true ? camera.position.distanceTo(orbit.target) : 0;
    if (!shouldRebase(worldTarget, origin, rebaseThreshold(viewDistance))) return;
    const newOrigin = snapOriginToTarget(worldTarget);
    const dx = newOrigin[0] - origin[0];
    const dy = newOrigin[1] - origin[1];
    const dz = newOrigin[2] - origin[2];
    camera.position.x -= dx;
    camera.position.y -= dy;
    camera.position.z -= dz;
    orbit.target.x -= dx;
    orbit.target.y -= dy;
    orbit.target.z -= dz;
    orbit.update();
    setRenderOrigin(newOrigin);
  });

  return null;
}
