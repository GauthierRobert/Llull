// In-Canvas layer of a study's face picking, inside the floating-origin group: the hovered face and the picked faces painted in the colour
// their condition will wear, and an arrow per face showing which way a load will act before it is added.

import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { CadDocument, Vec3 } from '@core/model/types';
import { useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { CONDITION_COLORS } from '@ui/viewModel/analysis/analysisItems';
import { loadVectorOn, type PickPurpose, type PickedFace } from '@ui/viewModel/studies/pickedConditions';
import { useDisposable } from '../../useDisposable';
import { previewGeometry } from '../preview/previewGeometry';
import { regionPositions } from '@ui/viewModel/faceEdit/faceMesh';
import { pickableTriangles } from '@ui/viewModel/faceEdit/faceTriangles';
import { LoadArrow } from './LoadArrow';
import { useStudyPickPointer } from './useStudyPickPointer';

const PURPOSE_COLOR: Readonly<Record<PickPurpose, string>> = {
  support: CONDITION_COLORS.constraint,
  load: CONDITION_COLORS.load,
  thermal: CONDITION_COLORS.temperature,
};

function FacePaint({ positions, color, opacity }: { positions: number[]; color: string; opacity: number }): React.ReactElement | null {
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

function positionsOf(entities: CadDocument['entities'], faces: readonly Pick<PickedFace, 'entityId' | 'region'>[]): number[] {
  return faces.flatMap(({ entityId, region }) => {
    const entity = entities[entityId];
    return entity === undefined ? [] : regionPositions(pickableTriangles(entity).triangles, region);
  });
}

/** The way a force or a pressure acts on the face; null for a condition with no direction. */
function arrowOf(face: PickedFace, purpose: PickPurpose, load: string, direction: Parameters<typeof loadVectorOn>[1]): Vec3 | null {
  if (purpose !== 'load' || load === 'gravity') return null;
  return loadVectorOn(face, load === 'pressure' ? 'into' : direction);
}

export function StudyPickLayer(): React.ReactElement | null {
  const active = useStudyPickStore((s) => s.analysisId !== null);
  const purpose = useStudyPickStore((s) => s.purpose);
  const faces = useStudyPickStore((s) => s.faces);
  const hover = useStudyPickStore((s) => s.hover);
  const draft = useStudyPickStore((s) => s.draft);
  const entities = useStore((s) => s.document.entities);
  const invalidate = useThree((s) => s.invalidate);
  useStudyPickPointer(active);
  useEffect(() => invalidate(), [active, faces, hover, draft, invalidate]);

  const picked = useMemo(() => positionsOf(entities, faces), [entities, faces]);
  const hovered = useMemo(() => (hover === null ? [] : positionsOf(entities, [hover])), [entities, hover]);
  if (!active) return null;
  const color = PURPOSE_COLOR[purpose];
  return (
    <group name="study-pick" userData={{ noEdges: true }}>
      <FacePaint positions={hovered} color={color} opacity={0.25} />
      <FacePaint positions={picked} color={color} opacity={0.6} />
      {faces.map((face) => {
        const direction = arrowOf(face, purpose, draft.load, draft.direction);
        return direction === null ? null : (
          <LoadArrow key={`${face.entityId}:${face.region[0] ?? 0}`} at={face.point} direction={direction} color={color} />
        );
      })}
    </group>
  );
}
