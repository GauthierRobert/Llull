// Live preview of a transform-gizmo drag (presentation only): while the drag runs, the selected entity's drawn object follows the gizmo
// target (the delta from the pre-drag pose, so an exploded offset is kept). After a commit the preview holds until the document answers:
// the entity changed → the object takes the committed pose; refused / nothing committed / cancelled → the pre-drag pose comes back.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Entity } from '@core/model/types';
import { useStore } from '@ui/store';
import { SceneObjectCache } from './sceneObjectCache';
import { markSceneMoved } from './frameActivity';

interface Pose {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly scale: THREE.Vector3;
}

const newPose = (): Pose => ({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1) });

const copyPose = (to: Pose, from: Pose): void => {
  to.position.copy(from.position);
  to.quaternion.copy(from.quaternion);
  to.scale.copy(from.scale);
};

interface PreviewState {
  phase: 'idle' | 'dragging' | 'pending';
  /** Bumped per drag: a late answer to an older commit never touches a newer drag. */
  generation: number;
  object: THREE.Object3D | null;
  /** The entity as it was when the drag began (pending: the commit is answered when the store's entity is no longer this one). */
  entity: Entity | null;
  /** The drawn object's pose before the drag. */
  readonly base: Pose;
  /** The gizmo target's pose before the drag. */
  readonly start: Pose;
}

const scratch = {
  quaternion: new THREE.Quaternion(),
  before: new THREE.Quaternion(),
  euler: new THREE.Euler(),
  vector: new THREE.Vector3(),
};

/** `object` = base moved by the target's change since `start`. */
function applyFollow(object: THREE.Object3D, state: PreviewState, target: THREE.Object3D): void {
  object.position.copy(state.base.position).add(scratch.vector.copy(target.position).sub(state.start.position));
  scratch.quaternion.copy(state.start.quaternion).invert().premultiply(target.quaternion);
  object.quaternion.copy(state.base.quaternion).premultiply(scratch.quaternion);
  object.scale.copy(state.base.scale).multiply(scratch.vector.copy(target.scale).divide(state.start.scale));
}

/** `object` = base moved by the document change from `before` to `after` (what the renderer would draw for `after`). */
function applyCommitted(object: THREE.Object3D, state: PreviewState, before: Entity, after: Entity): void {
  object.position.set(
    state.base.position.x + after.position[0] - before.position[0],
    state.base.position.y + after.position[1] - before.position[1],
    state.base.position.z + after.position[2] - before.position[2],
  );
  scratch.before.setFromEuler(scratch.euler.set(before.rotation[0], before.rotation[1], before.rotation[2], 'XYZ')).invert();
  scratch.quaternion.setFromEuler(scratch.euler.set(after.rotation[0], after.rotation[1], after.rotation[2], 'XYZ'));
  object.quaternion.copy(state.base.quaternion).premultiply(scratch.quaternion.multiply(scratch.before));
  object.scale.copy(state.base.scale);
}

export interface GizmoLivePreview {
  /** Drag start: remembers the poses of the drawn object and of the gizmo target. */
  begin(id: string, target: THREE.Object3D): void;
  /** Drag end with a dispatched commit: hold the preview until the document answers; returns the drag's generation. */
  hold(): number;
  /** Nothing committed, cancelled or refused: back to the pre-drag pose (only while `generation`, when given, is still current). */
  restore(generation?: number): void;
}

export function useGizmoLivePreview(targetRef: React.RefObject<THREE.Object3D | null>): GizmoLivePreview {
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const objectCache = useMemo(() => new SceneObjectCache(), []);
  const state = useRef<PreviewState>({ phase: 'idle', generation: 0, object: null, entity: null, base: newPose(), start: newPose() });

  const restore = useCallback(
    (generation?: number): void => {
      const own = state.current;
      if (generation !== undefined && generation !== own.generation) return;
      if (own.phase !== 'idle' && own.object !== null) {
        copyPose(own.object, own.base);
        markSceneMoved();
        invalidate();
      }
      own.phase = 'idle';
      own.object = null;
      own.entity = null;
    },
    [invalidate],
  );

  const begin = useCallback(
    (id: string, target: THREE.Object3D): void => {
      restore();
      const own = state.current;
      const object = objectCache.get(scene, id) ?? null;
      const entity = useStore.getState().document.entities[id];
      if (object === null || entity === undefined) return;
      copyPose(own.base, object);
      copyPose(own.start, target);
      own.object = object;
      own.entity = entity;
      own.phase = 'dragging';
      own.generation += 1;
    },
    [objectCache, scene, restore],
  );

  const hold = useCallback((): number => {
    if (state.current.phase === 'dragging') state.current.phase = 'pending';
    return state.current.generation;
  }, []);

  useFrame(() => {
    const own = state.current;
    const { object, entity } = own;
    if (own.phase === 'idle' || object === null || entity === null) return;
    if (own.phase === 'dragging') {
      const target = targetRef.current;
      if (target === null) return;
      applyFollow(object, own, target);
      markSceneMoved();
      return;
    }
    const now = useStore.getState().document.entities[entity.id];
    if (now === entity) return;
    if (now !== undefined) applyCommitted(object, own, entity, now);
    own.phase = 'idle';
    own.object = null;
    own.entity = null;
    markSceneMoved();
  });

  // Unmounted mid-drag (deselected, mode switch): never leave the object posed.
  useEffect(() => () => restore(), [restore]);

  return useMemo(() => ({ begin, hold, restore }), [begin, hold, restore]);
}
