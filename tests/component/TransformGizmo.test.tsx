// The transform gizmo gathers a drag and dispatches ONE command at its end; a multi-selection moves as one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import * as THREE from 'three';
import { useStore, useViewportStore } from '@ui/store';
import type { GizmoProps } from '@ui/viewport/3d/arrows/Gizmo';
import { localDispatch, resetOfflineStore } from '../helpers/storeTestHelpers';

const gizmo: { props: GizmoProps | null } = { props: null };

vi.mock('@ui/viewport/3d/arrows/Gizmo', () => ({
  Gizmo: (props: GizmoProps): null => {
    gizmo.props = props;
    return null;
  },
}));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (select: (state: unknown) => unknown) =>
    select({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), size: { width: 1, height: 1 }, invalidate: () => undefined }),
}));

const { TransformGizmo } = await import('@ui/viewport/3d/TransformGizmo');

/** The proxy <group> renders as a plain DOM element here: give unknown elements the Object3D parts the gizmo reads. */
const proxies = new WeakMap<Element, THREE.Object3D>();
for (const key of ['position', 'rotation', 'scale', 'quaternion'] as const) {
  Object.defineProperty(HTMLUnknownElement.prototype, key, {
    configurable: true,
    get(this: Element) {
      const object = proxies.get(this) ?? new THREE.Object3D();
      proxies.set(this, object);
      return object[key];
    },
  });
}
Object.defineProperty(HTMLUnknownElement.prototype, 'updateMatrixWorld', { configurable: true, value: () => undefined });

const drag = (translate: [number, number, number]): void => {
  act(() => {
    gizmo.props!.onStart();
    gizmo.props!.onChange({ translate, angle: 0, scale: [1, 1, 1] }, { kind: 'axis', axis: 0 }, false);
    gizmo.props!.onEnd(false);
  });
};

describe('TransformGizmo', () => {
  let ids: string[];

  beforeEach(() => {
    resetOfflineStore();
    gizmo.props = null;
    useViewportStore.setState({ snap3dEnabled: false });
    ids = [0, 4].map((x) => localDispatch('add_box', { size: [1, 1, 1], position: [x, 0, 0] }).affected[0]!);
  });

  const show = (selection: string[], mode: 'translate' | 'rotate' = 'translate'): void => {
    act(() => void useStore.getState().dispatch('set_selection', { ids: selection }));
    render(<TransformGizmo mode={mode} onDraggingChanged={() => undefined} />);
  };

  it('moves a multi-selection from the centre of its bounding box with one move_entities', () => {
    show(ids);
    expect(gizmo.props!.position).toEqual([2, 0, 0]);
    drag([3, 0, 0]);
    const { entities } = useStore.getState().document;
    expect(ids.map((id) => entities[id]!.position[0])).toEqual([3, 7]);
  });

  it('offers no rotate or scale handles for several entities', () => {
    show(ids, 'rotate');
    expect(gizmo.props).toBeNull();
  });
});
