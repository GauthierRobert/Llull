/**
 * Transform gizmo of the selection: one entity moves / rotates / scales; several move together (at the centre of their bounding box).
 * The <Gizmo> drives a sibling scene-graph <group>; on drag END the delta vs the pre-drag baseline is dispatched as move_entities |
 * rotate_entity | scale_entity (never mutated, R1). While dragging, the drawn entities follow the target (useGizmoLivePreview);
 * Escape cancels (pre-drag pose, nothing dispatched, selection kept). Scale is uniform (scale_entity is). Translate snaps through
 * `snap3d` (and the scan) and applies the snap at drag end; Shift moves finely and skips snapping. Nothing invalidates while idle.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { entityBoundsInDoc, mergeBounds } from '@core/geometry/bounds';
import type { Entity, Vec3 } from '@core/model/types';
import { type GizmoMode, useStore, useViewportStore } from '@ui/store';
import { useScanViewStore } from '@ui/store/scanViewStore';
import { useDirectEditStore } from '@ui/store/directEditStore';
import { useFaceEditStore } from '@ui/store/faceEditStore';
import { useFeatureSessionStore } from '@ui/store/featureSessionStore';
import { useAxisPickStore } from '@ui/store/axisPickStore';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { Gizmo } from './arrows/Gizmo';
import { axisVector, type HandleId } from './arrows/gizmoLayout';
import type { GizmoDelta } from './arrows/gizmoMath';
import { gizmoDragCommit, snapBackHint, uniformScaleFactor } from './gizmoCommit';
import { gizmoFramePosition } from './gizmoSpace';
import { scanSnapFor } from './scan/scanSnap';
import { type Snap3DType, type SnapPoint3D, collectSnapCandidates3D, snap3d } from './snap3d';
import { SnapIndicator3D } from './SnapIndicator3D';
import { useGizmoLivePreview } from './useGizmoLivePreview';

const SNAP3D_TOLERANCE = 0.8;

/** Matches the viewport Grid cellSize. */
const SNAP3D_GRID_STEP = 1;

interface Snap {
  position: Vec3;
  type: Snap3DType;
}

/** The entities the gizmo acts on, or null when it must hide (nothing, a locked layer, generated building geometry, a ref it cannot move). */
function useGizmoEntities(mode: GizmoMode): readonly Entity[] | null {
  const selection = useStore((s) => s.document.selection);
  const entities = useStore((s) => s.document.entities);
  const layers = useStore((s) => s.document.layers);
  return useMemo(() => {
    const picked = selection.flatMap((id) => entities[id] ?? []);
    if (picked.length === 0 || picked.length !== selection.length || (picked.length > 1 && mode !== 'translate')) return null;
    // Generated building geometry is edited through its element (Building panel), not the gizmo.
    const fixed = picked.some((entity) => layers[entity.layerId]?.locked === true || entity.tags?.includes('bim') === true);
    return fixed ? null : picked;
  }, [selection, entities, layers, mode]);
}

/** One entity: its own position. Several: the centre of their common bounding box. */
function gizmoCentre(entities: readonly Entity[]): Vec3 {
  const [first] = entities;
  if (first !== undefined && entities.length === 1) return gizmoFramePosition(first.position);
  const doc = useStore.getState().document;
  const { min, max } = entities.map((entity) => entityBoundsInDoc(doc, entity)).reduce(mergeBounds);
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function TransformGizmo({
  mode,
  onDraggingChanged,
}: {
  mode: GizmoMode;
  onDraggingChanged: (dragging: boolean) => void;
}): React.ReactElement | null {
  const entities = useGizmoEntities(mode);
  const ids = useMemo(() => entities?.map((entity) => entity.id) ?? [], [entities]);
  const editingCage = useDirectEditStore((s) => s.entityId !== null && ids.includes(s.entityId));
  const editingFaces = useFaceEditStore((s) => s.active);
  const inFeatureSession = useFeatureSessionStore((s) => s.session !== null);
  const pickingStudyFaces = useStudyPickStore((s) => s.analysisId !== null);
  const pickingAxis = useAxisPickStore((s) => s.picking);
  const pickingFaces = pickingStudyFaces || pickingAxis;
  const hidden = entities === null || editingCage || editingFaces || inFeatureSession || pickingFaces;

  const dispatch = useStore((s) => s.dispatch);
  const snap3dEnabled = useViewportStore((s) => s.snap3dEnabled);
  const snapToScan = useScanViewStore((s) => s.snapToScan);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);

  const targetRef = useRef<THREE.Group | null>(null);
  const preDrag = useRef({ position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1) });
  const startQuaternion = useRef(new THREE.Quaternion());
  const preview = useGizmoLivePreview(targetRef);

  const candidatesRef = useRef<ReadonlyArray<SnapPoint3D>>([]);
  const snapRef = useRef<Snap | null>(null);
  const [snap, setSnap] = useState<Snap | null>(null);

  const centre = useMemo((): Vec3 => (entities === null ? [0, 0, 0] : gizmoCentre(entities)), [entities]);
  // Where the gizmo stays between the release and the document's answer, so it does not jump back and forth; a new `entities` is the answer.
  const [pending, setPending] = useState<{ of: readonly Entity[] | null; position: Vec3 } | null>(null);

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const sole = entities?.length === 1 ? entities[0] : undefined;
    target.position.set(...centre);
    target.rotation.set(...(sole?.rotation ?? [0, 0, 0]));
    target.scale.set(1, 1, 1);
    target.updateMatrixWorld(true);
  }, [entities, centre]);

  const onStart = useCallback(() => {
    const target = targetRef.current;
    onDraggingChanged(true);
    if (!target) return;
    preDrag.current.position.copy(target.position);
    preDrag.current.rotation.copy(target.rotation);
    preDrag.current.scale.copy(target.scale);
    startQuaternion.current.copy(target.quaternion);
    candidatesRef.current = collectSnapCandidates3D(useStore.getState().document, ids);
    snapRef.current = null;
    preview.begin(ids, target);
  }, [ids, onDraggingChanged, preview]);

  const snapFor = (position: THREE.Vector3): Snap | null => {
    const found = snap3d(position.x, position.y, position.z, candidatesRef.current, SNAP3D_TOLERANCE, SNAP3D_GRID_STEP);
    // A scan point within a few px of the handle beats the grid (never an object snap).
    if (snapToScan && (!found.snapped || found.type === 'grid')) {
      const { renderOrigin } = useStore.getState();
      const scan = scanSnapFor([position.x, position.y, position.z], camera, size, renderOrigin);
      if (scan !== null) return { position: [scan[0], scan[1], scan[2]], type: 'scan-point' };
    }
    return found.snapped ? { position: [found.x, found.y, found.z], type: found.type } : null;
  };

  const onChange = (delta: GizmoDelta, handle: HandleId, shift: boolean): GizmoDelta => {
    const target = targetRef.current;
    if (!target) return delta;
    const start = preDrag.current.position;
    target.position.set(start.x + delta.translate[0], start.y + delta.translate[1], start.z + delta.translate[2]);
    if (mode === 'rotate') {
      const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axisVector(handle.axis)), delta.angle);
      target.quaternion.copy(startQuaternion.current).premultiply(turn);
    }
    if (mode === 'scale') target.scale.setScalar(uniformScaleFactor({ x: delta.scale[0], y: delta.scale[1], z: delta.scale[2] }));
    const next = mode === 'translate' && snap3dEnabled && !shift ? snapFor(target.position) : null;
    snapRef.current = next;
    setSnap(next);
    if (next === null) return delta;
    return { ...delta, translate: [next.position[0] - start.x, next.position[1] - start.y, next.position[2] - start.z] };
  };

  const onEnd = (cancelled: boolean): void => {
    onDraggingChanged(false);
    setSnap(null);
    const target = targetRef.current;
    const before = preDrag.current;
    if (cancelled || !target) {
      target?.position.copy(before.position);
      target?.rotation.copy(before.rotation);
      target?.scale.copy(before.scale);
      preview.restore();
      return;
    }
    const rawEnd = target.position.clone();
    const applied = mode === 'translate' ? snapRef.current : null;
    if (applied !== null) target.position.set(...applied.position);
    const commit = gizmoDragCommit(mode, ids, before, target);
    if (commit !== null) {
      const generation = preview.hold();
      if (mode === 'translate') setPending({ of: entities, position: [target.position.x, target.position.y, target.position.z] });
      dispatch(commit.name, commit.params, {
        onResult: ({ changed }) => {
          if (changed) return;
          preview.restore(generation);
          setPending(null);
        },
      });
    } else {
      preview.restore();
      target.position.copy(before.position);
      if (mode === 'translate') {
        const hint = snapBackHint(before.position, rawEnd, false, applied !== null, SNAP3D_GRID_STEP, useStore.getState().document.units);
        if (hint !== null) useStore.getState().setStatusMessage(hint);
      }
    }
    if (mode === 'scale') target.scale.set(1, 1, 1);
  };

  if (hidden) return null;

  return (
    <>
      <group ref={targetRef} position={[...centre]} rotation={(entities.length === 1 ? entities[0]?.rotation : undefined) ?? [0, 0, 0]} />
      <Gizmo
        key={mode}
        mode={mode}
        position={pending !== null && pending.of === entities ? pending.position : centre}
        onStart={onStart}
        onChange={onChange}
        onEnd={onEnd}
      />
      {snap !== null && <SnapIndicator3D position={snap.position} snapType={snap.type} />}
    </>
  );
}
