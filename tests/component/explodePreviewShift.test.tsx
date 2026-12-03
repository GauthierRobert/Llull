import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { createRoot, extend } from '@react-three/fiber';
import { Entities } from '@ui/viewport/3d/Entities';
import { execute } from '@core/commands/registry';
import { useStore } from '@ui/store';
import { useExplodePreviewStore } from '@ui/store/explodePreviewStore';
import { applyInstanceShift, previewShift, previewShiftFactor, resetInstanceShift } from '@ui/viewport/3d/explode/previewShift';
import { resetStore } from '../helpers/componentEntities';

extend(THREE as unknown as Parameters<typeof extend>[0]);

/** 09 EXP TR-EXP-13: the slider preview is a translation written into transforms, relative to the scale the renderers drew. */

const translationOf = (mesh: THREE.InstancedMesh, slot: number): number[] => {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(slot, matrix);
  return new THREE.Vector3().setFromMatrixPosition(matrix).toArray();
};

function meshAt(...positions: [number, number, number][]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), positions.length);
  positions.forEach((position, slot) => mesh.setMatrixAt(slot, new THREE.Matrix4().makeTranslation(...position)));
  return mesh;
}

describe('exploded-view slider preview shift', () => {
  beforeEach(() => {
    resetStore();
    useExplodePreviewStore.setState(useExplodePreviewStore.getInitialState());
  });

  it('moves nothing while the drawn scale is the shown scale', () => {
    useExplodePreviewStore.getState().publishRendered(new Map([['a', [1, 0, 0]]]), 1);
    expect(previewShiftFactor()).toBe(0);
    expect(previewShift('a')).toBeUndefined();
  });

  it('shifts by offset × (preview − drawn scale), only the exploded bodies', () => {
    useExplodePreviewStore.getState().publishRendered(new Map([['a', [1, 2, 0]]]), 1);
    useExplodePreviewStore.getState().setPreviewScale(3);
    expect(previewShift('a')).toEqual([2, 4, 0]);
    expect(previewShift('b')).toBeUndefined();
  });

  it('follows a committed document scale the renderers have not drawn yet', () => {
    let doc = useStore.getState().document;
    for (const position of [
      [0, 0, 0],
      [10, 0, 0],
    ])
      doc = execute(doc, 'add_box', { size: [2, 2, 2], position }).document;
    doc = execute(doc, 'auto_explode', {}).document;
    expect(doc.activeExplodedView?.id).toBe('explode-auto');
    useStore.setState({ document: execute(doc, 'set_active_exploded_view', { id: 'explode-auto', scale: 2 }).document });
    useExplodePreviewStore.getState().publishRendered(new Map([['x', [1, 0, 0]]]), 1);
    expect(previewShiftFactor()).toBe(1);
  });

  it('adds the shift to instance translations and restores them when the preview ends', () => {
    const mesh = meshAt([0, 0, 0], [5, 0, 0]);
    const ids = ['a', 'b'];
    useExplodePreviewStore.getState().publishRendered(new Map([['b', [1, 0, 0]]]), 1);
    useExplodePreviewStore.getState().setPreviewScale(2);
    applyInstanceShift(mesh, (slot) => ids[slot]);
    expect(translationOf(mesh, 0)).toEqual([0, 0, 0]);
    expect(translationOf(mesh, 1)).toEqual([6, 0, 0]);
    expect(mesh.boundingBox?.max.x).toBeCloseTo(6.5);

    useExplodePreviewStore.getState().setPreviewScale(3);
    applyInstanceShift(mesh, (slot) => ids[slot]);
    expect(translationOf(mesh, 1)).toEqual([7, 0, 0]);

    useExplodePreviewStore.getState().setPreviewScale(null);
    applyInstanceShift(mesh, (slot) => ids[slot]);
    expect(translationOf(mesh, 1)).toEqual([5, 0, 0]);
  });

  it('starts from the rewritten matrices after a reset (a writer refilled the buffer)', () => {
    const mesh = meshAt([0, 0, 0]);
    useExplodePreviewStore.getState().publishRendered(new Map([['a', [0, 0, 1]]]), 1);
    useExplodePreviewStore.getState().setPreviewScale(2);
    applyInstanceShift(mesh, () => 'a');
    mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 3, 0));
    resetInstanceShift(mesh);
    applyInstanceShift(mesh, () => 'a');
    expect(translationOf(mesh, 0)).toEqual([0, 3, 1]);
  });

  it('leaves a mesh untouched when nothing is previewed', () => {
    const mesh = meshAt([4, 0, 0]);
    mesh.instanceMatrix.version = 0;
    applyInstanceShift(mesh, () => 'a');
    expect(mesh.instanceMatrix.version).toBe(0);
    expect(translationOf(mesh, 0)).toEqual([4, 0, 0]);
  });
});

function headlessRenderer(): THREE.WebGLRenderer {
  const stub = {
    domElement: document.createElement('canvas'),
    xr: { addEventListener: (): void => {}, removeEventListener: (): void => {}, setAnimationLoop: (): void => {}, enabled: false },
    shadowMap: {},
    setPixelRatio: (): void => {},
    setSize: (): void => {},
    render: (): void => {},
    dispose: (): void => {},
    getPixelRatio: (): number => 1,
  };
  return stub as unknown as THREE.WebGLRenderer;
}

async function mountEntities(): Promise<{ scene: THREE.Group; unmount: () => Promise<void> }> {
  let scene = new THREE.Group();
  const root = createRoot(document.createElement('canvas'));
  await act(async () => {
    await root.configure({ gl: headlessRenderer(), frameloop: 'never' });
    root.render(
      <group ref={(g) => void (g && (scene = g))}>
        <Entities />
      </group>,
    );
  });
  return { scene, unmount: () => act(async () => root.unmount()) };
}

/** Drawn world position of `id`: its slot in an instanced batch, or its per-entity wrapper group plus the entity's own placement. */
function drawnPosition(scene: THREE.Object3D, id: string): number[] {
  let found: number[] | undefined;
  scene.updateMatrixWorld(true);
  scene.traverse((object) => {
    const data = object.userData as { instanceIds?: string[]; entityId?: string };
    if (object instanceof THREE.InstancedMesh && data.instanceIds !== undefined) {
      const slot = data.instanceIds.indexOf(id);
      if (slot >= 0 && slot < object.count) found = translationOf(object, slot);
    } else if (data.entityId === id) {
      const entity = useStore.getState().document.entities[id];
      const local = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).toArray();
      found = local.map((value, axis) => value + (entity?.position[axis] ?? 0));
    }
  });
  if (found === undefined) throw new Error(`not drawn: ${id}`);
  return found.map((value) => Math.round(value * 1000) / 1000);
}

describe('Entities: exploded bodies stay where they are drawn, the preview only translates them (09 EXP)', () => {
  beforeEach(() => {
    resetStore();
    useExplodePreviewStore.setState(useExplodePreviewStore.getInitialState());
  });

  it('draws batched and per-entity bodies at placement + offset × scale, live while the slider moves', async () => {
    let doc = useStore.getState().document;
    const ids: string[] = [];
    for (const [command, params] of [
      ['add_box', { size: [2, 2, 2], position: [-10, 0, 0] }],
      ['add_box', { size: [2, 2, 2], position: [10, 0, 0] }],
      ['add_torus', { position: [0, 10, 0] }],
    ] as const) {
      const result = execute(doc, command, params);
      doc = result.document;
      ids.push(result.affected[0] as string);
    }
    const exploded = execute(doc, 'auto_explode', {});
    useStore.setState({ document: exploded.document });
    const offsets = exploded.document.explodedViews?.['explode-auto']?.offsets ?? [];
    const expected = (id: string, scale: number): number[] => {
      const position = doc.entities[id]?.position ?? [0, 0, 0];
      const vector = offsets.find((offset) => offset.target === id)?.vector ?? [0, 0, 0];
      return position.map((value, axis) => Math.round((value + (vector[axis] ?? 0) * scale) * 1000) / 1000);
    };
    const { scene, unmount } = await mountEntities();
    for (const id of ids) expect(drawnPosition(scene, id), id).toEqual(expected(id, 1));

    await act(async () => useExplodePreviewStore.getState().setPreviewScale(2.5));
    for (const id of ids) expect(drawnPosition(scene, id), id).toEqual(expected(id, 2.5));

    // Release: the document takes the scale, the renderers redraw at it and the preview shift returns to zero.
    await act(async () => {
      useStore.setState({ document: execute(exploded.document, 'set_active_exploded_view', { id: 'explode-auto', scale: 2.5 }).document });
      useExplodePreviewStore.getState().setPreviewScale(null);
    });
    for (const id of ids) expect(drawnPosition(scene, id), id).toEqual(expected(id, 2.5));
    expect(previewShiftFactor()).toBe(0);
    await unmount();
  });
});
