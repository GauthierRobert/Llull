// The way a load acts on a picked face, at a constant size on screen: the tip touches the face when the load pushes into it.

import { useMemo } from 'react';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { Arrow, arrowDimensions } from '../arrows/Arrow';
import { ScreenSized } from '../arrows/ScreenSized';

const ARROW = arrowDimensions(64, 1.2);
const UP = new THREE.Vector3(0, 1, 0);

export function LoadArrow({ at, direction, color }: { at: Vec3; direction: Vec3; color: string }): React.ReactElement {
  const quaternion = useMemo(() => new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(...direction)), [direction]);
  return (
    <ScreenSized position={at} quaternion={quaternion}>
      <group position={[0, -ARROW.length, 0]}>
        <Arrow {...ARROW} color={color} renderOrder={26} />
      </group>
    </ScreenSized>
  );
}
