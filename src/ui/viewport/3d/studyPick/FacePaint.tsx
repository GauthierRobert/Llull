// A face of the model painted over: the one under the pointer, or the ones already picked.

import * as THREE from 'three';
import type { CadDocument } from '@core/model/types';
import type { PickedFace } from '@ui/studies/pickedConditions';
import { useDisposable } from '../../useDisposable';
import { previewGeometry } from '../preview/previewGeometry';
import { regionPositions } from '../faceEdit/faceMesh';
import { pickableTriangles } from '../faceEdit/faceTriangles';

export function FacePaint({
  positions,
  color,
  opacity,
}: {
  positions: number[];
  color: string;
  opacity: number;
}): React.ReactElement | null {
  const anchored = useDisposable(() => {
    const built = previewGeometry({ positions });
    return { ...built, dispose: () => built.geometry.dispose() };
  }, [positions]);
  const material = useDisposable(
    () =>
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      }),
    [color, opacity],
  );
  if (positions.length === 0) return null;
  return (
    <mesh
      geometry={anchored.geometry}
      material={material}
      position={[...anchored.anchor]}
      renderOrder={18}
      raycast={() => null}
      frustumCulled={false}
    />
  );
}

export function positionsOf(entities: CadDocument['entities'], faces: readonly Pick<PickedFace, 'entityId' | 'region'>[]): number[] {
  return faces.flatMap(({ entityId, region }) => {
    const entity = entities[entityId];
    return entity === undefined ? [] : regionPositions(pickableTriangles(entity).triangles, region);
  });
}
