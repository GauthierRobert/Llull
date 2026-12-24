// A group whose local unit is one CSS pixel: whatever is drawn inside keeps its size on screen while the camera moves.

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { pixelSizeAt } from './cameraPixels';

interface ScreenSizedProps {
  position: Vec3;
  quaternion?: THREE.Quaternion;
  name?: string;
  children: React.ReactNode;
}

const world = new THREE.Vector3();

export function ScreenSized({ position, quaternion, name, children }: ScreenSizedProps): React.ReactElement {
  const group = useRef<THREE.Group>(null);
  // Priority -1: scaled before the labels and overlays that read world positions from inside (positive priorities would take over rendering).
  useFrame(({ camera, size }) => {
    const own = group.current;
    if (own === null) return;
    camera.updateMatrixWorld();
    own.scale.setScalar(Math.max(1e-9, pixelSizeAt(camera, own.getWorldPosition(world), size.height)));
  }, -1);
  return (
    <group
      ref={group}
      position={[position[0], position[1], position[2]]}
      {...(quaternion ? { quaternion } : {})}
      {...(name ? { name } : {})}
    >
      {children}
    </group>
  );
}
