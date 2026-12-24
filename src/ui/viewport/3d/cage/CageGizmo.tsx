// Gizmo adapter of direct cage editing: the app's transform gizmo at the selection centroid moves / rotates / scales the picked cage
// elements. The preview follows through the gesture and on release ONE command is dispatched (commitGesture ->
// edit_subdivision_cage) -- nothing is mutated here.

import { useMemo, useRef } from 'react';
import type { SubdivisionEntity, Vec3 } from '@core/model/types';
import { useToolStore } from '@ui/store';
import { Gizmo } from '../arrows/Gizmo';
import { axisVector, type HandleId } from '../arrows/gizmoLayout';
import type { GizmoDelta } from '../arrows/gizmoMath';
import { type CageSelection, selectionCentroidWorld } from '@ui/viewModel/cage/cageSelection';
import { cancelGesture, commitGesture, updateGesture } from './gestureActions';

interface CageGizmoProps {
  readonly cage: SubdivisionEntity;
  readonly selection: CageSelection;
  readonly onDraggingChanged: (dragging: boolean) => void;
}

export function CageGizmo({ cage, selection, onDraggingChanged }: CageGizmoProps): React.ReactElement | null {
  const mode = useToolStore((s) => s.gizmoMode);
  const centroid = useMemo(() => selectionCentroidWorld(cage, selection), [cage, selection]);
  // The pivot of a running gesture: the centroid it started from, not the one the preview moves.
  const pivot = useRef<Vec3>([0, 0, 0]);
  if (centroid === null) return null;

  const onStart = (): void => {
    pivot.current = centroid;
    onDraggingChanged(true);
  };
  const onChange = (delta: GizmoDelta, handle: HandleId): undefined => {
    if (mode === 'translate') updateGesture({ kind: 'translate', delta: [...delta.translate] });
    else if (mode === 'rotate') {
      updateGesture({ kind: 'rotate', axis: axisVector(handle.axis), angleDeg: (delta.angle * 180) / Math.PI, pivot: pivot.current });
    } else updateGesture({ kind: 'scale', factors: [...delta.scale], pivot: pivot.current });
  };
  const onEnd = (cancelled: boolean): void => {
    onDraggingChanged(false);
    if (cancelled) cancelGesture();
    else commitGesture();
  };

  return <Gizmo key={mode} mode={mode} position={centroid} onStart={onStart} onChange={onChange} onEnd={onEnd} />;
}
