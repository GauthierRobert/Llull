// In-Canvas layer of B-rep face handle editing (04 DIR M1), inside the floating-origin group (positions are world space): the hovered and
// picked patches and the handle arrow on the picked face. Input comes from useFacePointer / useFaceKeys; the ghost from RemotePreviewLayer.

import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useSoleSelectedEntity } from '@ui/store/selectionHooks';
import { runHostQuery } from '@ui/hooks/useHostQuery';
import { useFaceEditStore } from '@ui/store/faceEditStore';
import { useDisposable } from '../../useDisposable';
import { DragGrip } from '../arrows/DragGrip';
import { useOrientation } from '../arrows/orientation';
import { useHandlePalette } from '../arrows/palette';
import { ScreenSized } from '../arrows/ScreenSized';
import { previewGeometry } from '../preview/previewGeometry';
import { CAGE_COLORS } from '../cage/cagePalette';
import { HANDLE_PX } from '@ui/viewModel/faceEdit/faceDragMath';
import { canEditFaces } from '@ui/viewModel/faceEdit/faceEditModel';
import { regionPositions } from '@ui/viewModel/faceEdit/faceMesh';
import { faceLabels } from '@ui/viewModel/faceEdit/facePicking';
import { pickableTriangles } from '@ui/viewModel/faceEdit/faceTriangles';
import { useFaceKeys } from './useFaceKeys';
import { useFacePointer } from './useFacePointer';

function Patch({ positions, color, opacity }: { positions: number[]; color: string; opacity: number }): React.ReactElement | null {
  const anchored = useDisposable(() => {
    const built = previewGeometry({ positions });
    return { ...built, dispose: () => built.geometry.dispose() };
  }, [positions]);
  const material = useDisposable(
    () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, side: THREE.DoubleSide }),
    [color, opacity],
  );
  return positions.length === 0 ? null : (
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

function Handle(): React.ReactElement | null {
  const pick = useFaceEditStore((s) => s.pick);
  const value = useFaceEditStore((s) => s.value);
  const op = useFaceEditStore((s) => s.op);
  const palette = useHandlePalette();
  const quaternion = useOrientation(pick?.normal ?? [0, 0, 1]);
  if (pick === null || op === 'move_feature') return null;
  const shift = value !== null && op !== 'draft' ? value : 0;
  const position = [
    pick.point[0] + pick.normal[0] * shift,
    pick.point[1] + pick.normal[1] * shift,
    pick.point[2] + pick.normal[2] * shift,
  ] as const;
  // Constant on-screen size, reaching as far as the pointer can grab it (HANDLE_PX).
  return (
    <ScreenSized position={position} quaternion={quaternion} name="face-handle">
      <DragGrip color={value !== null && value < 0 ? palette.cut : palette.add} length={HANDLE_PX} renderOrder={24} />
    </ScreenSized>
  );
}

export function FaceEditLayer(): React.ReactElement | null {
  const active = useFaceEditStore((s) => s.active);
  const sole = useSoleSelectedEntity();
  const target = canEditFaces(sole) ? sole : undefined;
  const pickEntity = useFaceEditStore((s) => s.entityId);
  const region = useFaceEditStore((s) => s.region);
  const hover = useFaceEditStore((s) => s.hover);
  const invalidate = useThree((s) => s.invalidate);
  useFacePointer(active ? target : undefined);
  useFaceKeys(active && target !== undefined);

  // The kernel names the face of every display triangle (exact highlight); without it (mesh kernel, too many triangles) the picker falls back to its heuristic.
  useEffect(() => {
    if (!active || target === undefined) {
      useFaceEditStore.getState().setLabels(null);
      return undefined;
    }
    let cancelled = false;
    void runHostQuery('inspect_face_triangles', { entityId: target.id }).then(({ data, isError }) => {
      if (cancelled) return;
      const faces =
        !isError && typeof data === 'object' && data !== null ? (data as { faceOfTriangle?: unknown }).faceOfTriangle : undefined;
      useFaceEditStore.getState().setLabels(Array.isArray(faces) ? { entity: target, value: faceLabels(faces as number[]) } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [active, target]);
  // A pick belongs to one version of one entity: a new selection or a committed edit drops it.
  useEffect(() => {
    const edit = useFaceEditStore.getState();
    if (edit.active && edit.entityId !== null && edit.entityId !== target?.id) edit.clearPick();
  }, [target?.id]);
  useEffect(() => {
    if (active && target === undefined) useFaceEditStore.getState().stop();
  }, [active, target]);
  const pick = useFaceEditStore((s) => s.pick);
  useEffect(() => invalidate(), [pick, hover, region, invalidate]);

  const patches = useMemo(() => {
    if (target === undefined || !active) return { picked: [] as number[], hovered: [] as number[] };
    const { triangles } = pickableTriangles(target);
    return {
      picked: pickEntity === target.id ? regionPositions(triangles, region) : [],
      hovered: hover === null ? [] : regionPositions(triangles, hover.region),
    };
  }, [target, active, pickEntity, region, hover]);

  if (!active || target === undefined) return null;
  return (
    <group name="face-edit">
      <Patch positions={patches.hovered} color={CAGE_COLORS.hover} opacity={0.22} />
      <Patch positions={patches.picked} color={CAGE_COLORS.selected} opacity={0.32} />
      <Handle />
    </group>
  );
}
