// Line/LineSegments at an entity's position; geometry + material disposed on change / unmount.

import type * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { useReleaseOnCleanup } from '../../useDisposable';

export function PlacedLineObject({ object, position }: { object: THREE.Line | THREE.LineSegments; position: Vec3 }): React.ReactElement {
  useReleaseOnCleanup(object, (built) => {
    built.geometry.dispose();
    (built.material as THREE.Material).dispose();
  });

  // The object's own position is its float32-safe anchor (see dimensionGeometry); add it in float64.
  const placed: Vec3 = [position[0] + object.position.x, position[1] + object.position.y, position[2] + object.position.z];
  return <primitive object={object} position={placed} />;
}
