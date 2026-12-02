/**
 * Gizmo for the sole selected 3D entity. TransformControls drives a sibling scene-graph <group>; on drag END the
 * delta vs the pre-drag baseline is dispatched as move_entities | rotate_entity | scale_entity (never mutated, R1).
 * The group syncs FROM the entity only on entity/render-origin change, so the gizmo owns it mid-drag (no feedback loop).
 * While dragging, the drawn entity follows the target (useGizmoLivePreview); Escape cancels the drag (pre-drag pose, nothing
 * dispatched, selection kept). Scale is held uniform (scale_entity is uniform): the dragged axis's factor applies to all three,
 * so what is shown is what commits; reset to 1 after commit (geometry carries size).
 * Translate snapping polls `snap3d` in useFrame, kept in a ref and applied at drag end; React state changes only when
 * the indicator does, and nothing invalidates while idle (demand frameloop).
 */

import { useEffect, useRef, useCallback, useState, type MutableRefObject } from 'react';
import { TransformControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { TransformControls as TransformControlsImpl } from 'three-stdlib';
import { type GizmoMode, useStore, useViewportStore } from '@ui/store';
import { useSoleSelectedEntity } from '@ui/store/selectionHooks';
import { gizmoFramePosition } from './gizmoSpace';
import { type Snap3DType, type SnapPoint3D, collectSnapCandidates3D, snap3d } from './snap3d';
import { SnapIndicator3D } from './SnapIndicator3D';
import { scanSnapFor } from './scan/scanSnap';
import { useScanViewStore } from '@ui/store/scanViewStore';
import { gizmoDragCommit, snapBackHint, uniformScaleFactor } from './gizmoCommit';
import { useDirectEditStore } from '@ui/store/directEditStore';
import { useFaceEditStore } from '@ui/store/faceEditStore';
import { useEscapeLayer } from '@ui/hooks/useEscapeLayer';
import { useGizmoLivePreview } from './useGizmoLivePreview';

// 'dragging-changed' / 'objectChange' are not in Object3DEventMap; `pointerUp` (ends a drag) is a public field typed private.
type DraggingDispatcher = {
  addEventListener(type: 'dragging-changed', cb: (event: { value: boolean }) => void): void;
  removeEventListener(type: 'dragging-changed', cb: (event: { value: boolean }) => void): void;
  addEventListener(type: 'objectChange', cb: () => void): void;
  removeEventListener(type: 'objectChange', cb: () => void): void;
  pointerUp(pointer: { button: number }): void;
  /** Back to the pose at drag start. */
  reset(): unknown;
};

const gizmoControls = (controls: TransformControlsImpl | null): DraggingDispatcher | null =>
  controls as unknown as DraggingDispatcher | null;

const SNAP3D_TOLERANCE = 0.8;

/** Matches the viewport Grid cellSize. */
const SNAP3D_GRID_STEP = 1;

interface Indicator {
  position: readonly [number, number, number];
  type: Snap3DType;
}

const NO_INDICATOR: Indicator = { position: [0, 0, 0], type: 'none' };

export function TransformGizmo({
  mode,
  onDraggingChanged,
}: {
  mode: GizmoMode;
  onDraggingChanged: (dragging: boolean) => void;
}): React.ReactElement | null {
  // Hidden for 0 or multi-select.
  const entity = useSoleSelectedEntity();
  const selectedId = entity?.id;
  const dispatch = useStore((s) => s.dispatch);
  const snap3dEnabled = useViewportStore((s) => s.snap3dEnabled);
  const editingCage = useDirectEditStore((s) => s.entityId !== null && s.entityId === selectedId);
  const editingFaces = useFaceEditStore((s) => s.active);
  const onLockedLayer = useStore((s) => entity !== undefined && s.document.layers[entity.layerId]?.locked === true);

  const snapToScan = useScanViewStore((s) => s.snapToScan);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);

  const targetRef = useRef<THREE.Group | null>(null);

  const preDragPos = useRef<THREE.Vector3>(new THREE.Vector3());
  const preDragRot = useRef<THREE.Euler>(new THREE.Euler());
  const preDragScale = useRef<THREE.Vector3>(new THREE.Vector3(1, 1, 1));

  const controlsRef = useRef<TransformControlsImpl>(null);
  const isDraggingRef = useRef(false);
  const cancelledRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const preview = useGizmoLivePreview(targetRef);

  // Rebuilt on selection change and at drag start.
  const snapCandidatesRef = useRef<ReadonlyArray<SnapPoint3D>>([]);
  const activeSnapRef = useRef<{ x: number; y: number; z: number; type: Snap3DType } | null>(null);

  // Pushed to React only on change; the ref holds the last value pushed.
  const [indicator, setIndicator] = useState<Indicator>(NO_INDICATOR);
  const indicatorRef = useRef<Indicator>(NO_INDICATOR);
  const showIndicator = useCallback((next: Indicator) => {
    const last = indicatorRef.current;
    if (
      next.type === last.type &&
      next.position[0] === last.position[0] &&
      next.position[1] === last.position[1] &&
      next.position[2] === last.position[2]
    ) {
      return;
    }
    indicatorRef.current = next;
    setIndicator(next);
  }, []);

  // Drag start rebuilds again, so document edits never leave a drag stale.
  useEffect(() => {
    snapCandidatesRef.current = collectSnapCandidates3D(useStore.getState().document, selectedId);
  }, [selectedId]);

  useEffect(() => {
    const target = targetRef.current;
    if (!entity || !target) return;
    target.position.set(...gizmoFramePosition(entity.position));
    target.rotation.set(entity.rotation[0], entity.rotation[1], entity.rotation[2]);
    target.scale.set(1, 1, 1);
    target.updateMatrixWorld(true);
  }, [entity]);

  // No setState / invalidate unless a snapping translate drag is running.
  useFrame(() => {
    if (!isDraggingRef.current || mode !== 'translate' || !snap3dEnabled) {
      if (indicatorRef.current.type !== 'none') {
        showIndicator({ ...indicatorRef.current, type: 'none' });
      }
      return;
    }

    const target = targetRef.current;
    if (!target) return;
    // the target lives in the offset group, i.e. in document coordinates (gizmoSpace.ts).
    const objectSnap = snap3d(
      target.position.x,
      target.position.y,
      target.position.z,
      snapCandidatesRef.current,
      SNAP3D_TOLERANCE,
      SNAP3D_GRID_STEP,
    );
    // A scan point within a few px of the handle beats the grid (never an object snap).
    const scanPoint =
      snapToScan && (!objectSnap.snapped || objectSnap.type === 'grid')
        ? scanSnapFor([target.position.x, target.position.y, target.position.z], camera, size, useStore.getState().renderOrigin)
        : null;
    const result =
      scanPoint === null ? objectSnap : { x: scanPoint[0], y: scanPoint[1], z: scanPoint[2], type: 'scan-point' as const, snapped: true };

    activeSnapRef.current = result.snapped ? { x: result.x, y: result.y, z: result.z, type: result.type } : null;

    showIndicator({ position: gizmoFramePosition([result.x, result.y, result.z]), type: result.snapped ? result.type : 'none' });
  });

  const handleDraggingChanged = useCallback(
    (event: { value: boolean }) => {
      const nowDragging = event.value;
      onDraggingChanged(nowDragging);
      setDragging(nowDragging);
      isDraggingRef.current = nowDragging;
      const target = targetRef.current;

      if (nowDragging) {
        if (!target) return;
        cancelledRef.current = false;
        preDragPos.current.copy(target.position);
        preDragRot.current.copy(target.rotation);
        preDragScale.current.copy(target.scale);
        snapCandidatesRef.current = collectSnapCandidates3D(useStore.getState().document, selectedId);
        activeSnapRef.current = null;
        if (selectedId) preview.begin(selectedId, target);
        return;
      }

      showIndicator({ ...indicatorRef.current, type: 'none' });

      if (cancelledRef.current) {
        cancelledRef.current = false;
        preview.restore();
        return;
      }
      if (!selectedId || !target) {
        preview.restore();
        return;
      }

      const rawEnd = target.position.clone();
      let snapApplied = false;
      if (mode === 'translate') {
        const snap = activeSnapRef.current;
        if (snap && snap3dEnabled) {
          target.position.set(...gizmoFramePosition([snap.x, snap.y, snap.z]));
          snapApplied = true;
        }
      }
      const commit = gizmoDragCommit(
        mode,
        selectedId,
        { position: preDragPos.current, rotation: preDragRot.current, scale: preDragScale.current },
        { position: target.position, rotation: target.rotation, scale: target.scale },
      );
      if (commit !== null) {
        const generation = preview.hold();
        dispatch(commit.name, commit.params, {
          onResult: ({ changed }) => {
            if (!changed) preview.restore(generation);
          },
        });
      } else {
        preview.restore();
        if (mode === 'translate') {
          const hint = snapBackHint(preDragPos.current, rawEnd, false, snapApplied, SNAP3D_GRID_STEP, useStore.getState().document.units);
          if (hint !== null) useStore.getState().setStatusMessage(hint);
        }
      }
      if (mode === 'scale') target.scale.set(1, 1, 1);
    },
    [selectedId, mode, dispatch, onDraggingChanged, snap3dEnabled, showIndicator, preview],
  );

  // scale_entity is uniform: the dragged axis drives all three, so the gizmo (and the preview) show what commits.
  const holdUniformScale = useCallback(() => {
    const target = targetRef.current;
    if (mode !== 'scale' || !isDraggingRef.current || !target) return;
    target.scale.setScalar(uniformScaleFactor(target.scale));
  }, [mode]);

  useEffect(() => {
    const controls = gizmoControls(controlsRef.current);
    if (!controls) return;
    controls.addEventListener('dragging-changed', handleDraggingChanged);
    controls.addEventListener('objectChange', holdUniformScale);
    return () => {
      controls.removeEventListener('dragging-changed', handleDraggingChanged);
      controls.removeEventListener('objectChange', holdUniformScale);
    };
  }, [handleDraggingChanged, holdUniformScale]);

  // Escape mid-drag: back to the pre-drag pose, end the drag, commit nothing (the selection stays: the layer consumes the key).
  const cancelDrag = useCallback(() => {
    const controls = gizmoControls(controlsRef.current);
    if (!controls) return;
    cancelledRef.current = true;
    controls.reset();
    controls.pointerUp({ button: 0 });
  }, []);
  useEscapeLayer(dragging, cancelDrag);

  // Generated building geometry is edited through its element (Building panel), not the gizmo.
  if (!entity || editingCage || editingFaces || onLockedLayer || entity.tags?.includes('bim') === true) return null;

  const [x, y, z] = gizmoFramePosition(entity.position);

  return (
    <>
      <group ref={targetRef} position={[x, y, z]} rotation={entity.rotation} />
      <TransformControls ref={controlsRef} object={targetRef as unknown as MutableRefObject<THREE.Object3D>} mode={mode} size={0.8} />
      {snap3dEnabled && mode === 'translate' && indicator.type !== 'none' && (
        <SnapIndicator3D position={indicator.position} snapType={indicator.type} />
      )}
    </>
  );
}
