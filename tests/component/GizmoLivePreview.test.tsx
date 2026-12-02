// The transform gizmo previews its drag on the drawn entity (presentation only) and puts it back when nothing is committed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import * as THREE from 'three';
import { useStore } from '@ui/store';
import type { GizmoLivePreview } from '@ui/viewport/3d/useGizmoLivePreview';
import { localDispatch, resetOfflineStore } from '../helpers/storeTestHelpers';

const scene = new THREE.Scene();
const frames: { callback: (() => void) | null } = { callback: null };

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    frames.callback = callback;
  },
  useThree: (select: (state: { scene: THREE.Scene; invalidate: () => void }) => unknown) => select({ scene, invalidate: () => undefined }),
}));

const { useGizmoLivePreview } = await import('@ui/viewport/3d/useGizmoLivePreview');

const target = new THREE.Group();
const handle: { preview: GizmoLivePreview | null } = { preview: null };

function Harness(): null {
  handle.preview = useGizmoLivePreview({ current: target });
  return null;
}

const tick = (): void => frames.callback?.();

describe('useGizmoLivePreview', () => {
  let drawn: THREE.Mesh;
  let boxId: string;

  beforeEach(() => {
    resetOfflineStore();
    boxId = localDispatch('add_box', { size: [1, 1, 1], position: [2, 0, 0] }).affected[0]!;
    scene.clear();
    drawn = new THREE.Mesh();
    drawn.name = boxId;
    drawn.position.set(2, 0, 0);
    scene.add(drawn);
    target.position.set(2, 0, 0);
    target.rotation.set(0, 0, 0);
    target.scale.set(1, 1, 1);
    render(<Harness />);
  });

  it('the drawn entity follows the gizmo while dragging and returns on cancel', () => {
    handle.preview!.begin(boxId, target);
    target.position.set(5, 1, 0);
    target.scale.setScalar(2);
    tick();
    expect(drawn.position.toArray()).toEqual([5, 1, 0]);
    expect(drawn.scale.toArray()).toEqual([2, 2, 2]);
    handle.preview!.restore();
    expect(drawn.position.toArray()).toEqual([2, 0, 0]);
    expect(drawn.scale.toArray()).toEqual([1, 1, 1]);
  });

  it('after a commit the preview holds until the document answers, then takes the committed pose', () => {
    handle.preview!.begin(boxId, target);
    target.position.set(4, 0, 0);
    tick();
    handle.preview!.hold();
    tick();
    expect(drawn.position.x).toBe(4);
    act(() => useStore.getState().dispatch('move_entities', { ids: [boxId], delta: [2, 0, 0] }));
    tick();
    expect(drawn.position.toArray()).toEqual([4, 0, 0]);
    // settled: later frames no longer drive the object
    target.position.set(9, 0, 0);
    tick();
    expect(drawn.position.x).toBe(4);
  });

  it('a refused commit restores the pre-drag pose; a late answer never touches a newer drag', () => {
    handle.preview!.begin(boxId, target);
    target.position.set(4, 0, 0);
    tick();
    const first = handle.preview!.hold();
    target.position.set(2, 0, 0);
    handle.preview!.begin(boxId, target);
    target.position.set(6, 0, 0);
    tick();
    handle.preview!.restore(first);
    tick();
    expect(drawn.position.x).toBe(6);
    handle.preview!.restore(handle.preview!.hold());
    expect(drawn.position.x).toBe(2);
  });
});
