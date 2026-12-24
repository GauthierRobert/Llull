// Live preview of a transform-gizmo drag (presentation only): while the drag runs, the selected entity's drawn object follows the gizmo
// target (the delta from the pre-drag pose, so an exploded offset is kept). After a commit the preview holds until the document answers:
// the entity changed → the object takes the committed pose; refused / nothing committed / cancelled → the pre-drag pose comes back.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Entity } from '@core/model/types';
import { useStore } from '@ui/store';
import { SceneObjectCache } from './sceneObjectCache';
import { setDraggedEntities } from './dragPreviewStore';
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

/** One dragged entity as it was when the drag began, and its drawn object with that object's pre-drag pose once there is one. */
interface Item {
  readonly entity: Entity;
  drawn: { readonly object: THREE.Object3D; readonly base: Pose } | null;
}

type Drawn = NonNullable<Item['drawn']>;

interface PreviewState {
  phase: 'idle' | 'dragging' | 'pending';
  /** Bumped per drag: a late answer to an older commit never touches a newer drag. */
  generation: number;
  items: readonly Item[];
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
function applyFollow({ object, base }: Drawn, start: Pose, target: THREE.Object3D): void {
  object.position.copy(base.position).add(scratch.vector.copy(target.position).sub(start.position));
  scratch.quaternion.copy(start.quaternion).invert().premultiply(target.quaternion);
  object.quaternion.copy(base.quaternion).premultiply(scratch.quaternion);
  object.scale.copy(base.scale).multiply(scratch.vector.copy(target.scale).divide(start.scale));
}

/** `object` = base moved by the document change from `entity` to `after` (what the renderer would draw for `after`). */
function applyCommitted({ object, base }: Drawn, entity: Entity, after: Entity): void {
  object.position.set(
    base.position.x + after.position[0] - entity.position[0],
    base.position.y + after.position[1] - entity.position[1],
    base.position.z + after.position[2] - entity.position[2],
  );
  scratch.before.setFromEuler(scratch.euler.set(entity.rotation[0], entity.rotation[1], entity.rotation[2], 'XYZ')).invert();
  scratch.quaternion.setFromEuler(scratch.euler.set(after.rotation[0], after.rotation[1], after.rotation[2], 'XYZ'));
  object.quaternion.copy(base.quaternion).premultiply(scratch.quaternion.multiply(scratch.before));
  object.scale.copy(base.scale);
}

export interface GizmoLivePreview {
  /** Drag start: remembers the poses of the drawn object(s) and of the gizmo target. */
  begin(ids: string | readonly string[], target: THREE.Object3D): void;
  /** Drag end with a dispatched commit: hold the preview until the document answers; returns the drag's generation. */
  hold(): number;
  /** Nothing committed, cancelled or refused: back to the pre-drag pose (only while `generation`, when given, is still current). */
  restore(generation?: number): void;
}

export function useGizmoLivePreview(targetRef: React.RefObject<THREE.Object3D | null>): GizmoLivePreview {
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const objectCache = useMemo(() => new SceneObjectCache(), []);
  const state = useRef<PreviewState>({ phase: 'idle', generation: 0, items: [], start: newPose() });

  const end = useCallback((): void => {
    state.current.phase = 'idle';
    state.current.items = [];
    setDraggedEntities([]);
  }, []);

  const restore = useCallback(
    (generation?: number): void => {
      const own = state.current;
      if (generation !== undefined && generation !== own.generation) return;
      if (own.phase !== 'idle') {
        for (const { drawn } of own.items) if (drawn !== null) copyPose(drawn.object, drawn.base);
        markSceneMoved();
        invalidate();
      }
      end();
    },
    [invalidate, end],
  );

  /** The item's object: an instanced entity only gets one after it has left its batch, a frame or so into the drag. */
  const drawnOf = useCallback(
    (item: Item): Drawn | null => {
      if (item.drawn !== null) return item.drawn;
      const object = objectCache.get(scene, item.entity.id);
      if (object === undefined) return null;
      const base = newPose();
      copyPose(base, object);
      item.drawn = { object, base };
      return item.drawn;
    },
    [objectCache, scene],
  );

  const begin = useCallback(
    (ids: string | readonly string[], target: THREE.Object3D): void => {
      restore();
      const own = state.current;
      const items = (typeof ids === 'string' ? [ids] : ids).flatMap((id): Item[] => {
        const entity = useStore.getState().document.entities[id];
        return entity === undefined ? [] : [{ entity, drawn: null }];
      });
      if (items.length === 0) return;
      for (const item of items) drawnOf(item);
      copyPose(own.start, target);
      own.items = items;
      own.phase = 'dragging';
      own.generation += 1;
      setDraggedEntities(items.map((item) => item.entity.id));
    },
    [restore, drawnOf],
  );

  const hold = useCallback((): number => {
    if (state.current.phase === 'dragging') state.current.phase = 'pending';
    return state.current.generation;
  }, []);

  useFrame(() => {
    const own = state.current;
    if (own.phase === 'idle') return;
    if (own.phase === 'dragging') {
      const target = targetRef.current;
      if (target === null) return;
      for (const item of own.items) {
        const drawn = drawnOf(item);
        if (drawn !== null) applyFollow(drawn, own.start, target);
      }
      markSceneMoved();
      return;
    }
    const { entities } = useStore.getState().document;
    if (own.items.every((item) => entities[item.entity.id] === item.entity)) return;
    for (const item of own.items) {
      const now = entities[item.entity.id];
      const drawn = drawnOf(item);
      if (now !== undefined && drawn !== null) applyCommitted(drawn, item.entity, now);
    }
    end();
    markSceneMoved();
  });

  // Unmounted mid-drag (deselected, mode switch): never leave the object posed.
  useEffect(() => () => restore(), [restore]);

  return useMemo(() => ({ begin, hold, restore }), [begin, hold, restore]);
}
