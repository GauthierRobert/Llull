// In-Canvas layer of a study's face picking, inside the floating-origin group: the hovered face and the picked faces painted in the colour
// their condition will wear, and an arrow per face showing which way a load will act before it is added.

import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import type { Vec3 } from '@core/model/types';
import { useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { CONDITION_COLORS } from '@ui/panels/analysis/analysisItems';
import { loadVectorOn, type PickPurpose, type PickedFace } from '@ui/studies/pickedConditions';
import { LoadArrow } from './LoadArrow';
import { FacePaint, positionsOf } from './FacePaint';
import { useFacePickPointer, type FacePickTarget } from './useFacePickPointer';

const PURPOSE_COLOR: Readonly<Record<PickPurpose, string>> = {
  support: CONDITION_COLORS.constraint,
  load: CONDITION_COLORS.load,
  thermal: CONDITION_COLORS.temperature,
};

const PICK_TARGET: FacePickTarget = {
  parts: () => {
    const { entities } = useStore.getState().document;
    return useStudyPickStore.getState().partIds.flatMap((id) => {
      const entity = entities[id];
      return entity === undefined ? [] : [entity];
    });
  },
  onHover: (face) => useStudyPickStore.getState().setHover(face === null ? null : { entityId: face.entityId, region: face.region }),
  onPick: (face) => useStudyPickStore.getState().toggleFace(face),
};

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
  useFacePickPointer(active, PICK_TARGET);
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
