import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import * as THREE from 'three';
import { createRoot, extend } from '@react-three/fiber';
import { execute } from '@core/commands/registry';
import { decodedTransforms } from '@core/geometry/instanceArrays';
import { instanceMemberId } from '@core/model/instanceArray';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { deleteSelection, duplicateSelection, moveSelection } from '@ui/actions/selectionActions';
import { useStore, useViewportStore } from '@ui/store';
import { HOVER_TINT, SELECTED_TINT } from '@ui/viewport/3d/instanceArray/arrayTint';
import { ensureBvhSetup } from '@ui/viewport/3d/bvhSetup';
import { Entities } from '@ui/viewport/3d/Entities';
import { resetViewportStores } from '../helpers/componentEntities';

extend(THREE as unknown as Parameters<typeof extend>[0]);
ensureBvhSetup();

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

/** A bolt component (a box) placed on a `counts` grid as ONE instance array: no Entity per member. */
function arrayDocument(counts: [number, number, number], extra: Record<string, unknown> = {}): CadDocument {
  let doc = createEmptyDocument();
  doc = execute(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] }).document;
  doc = execute(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' }).document;
  doc = execute(doc, 'add_instance_array', { componentId: 'bolt', counts, step: [10, 10, 10], color: '#3366cc', ...extra }).document;
  return doc;
}

async function mount(element: React.ReactElement): Promise<{ scene: THREE.Group; unmount: () => Promise<void> }> {
  let scene = new THREE.Group();
  const root = createRoot(document.createElement('canvas'));
  await act(async () => {
    await root.configure({ gl: headlessRenderer(), frameloop: 'never' });
    root.render(<group ref={(g) => void (g && (scene = g))}>{element}</group>);
  });
  return { scene, unmount: () => act(async () => root.unmount()) };
}

function drawn(scene: THREE.Object3D): THREE.InstancedMesh[] {
  const found: THREE.InstancedMesh[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.InstancedMesh && o.count > 0) found.push(o);
  });
  return found;
}

describe('instance arrays in the viewport', () => {
  beforeEach(() => {
    resetViewportStores();
  });

  it('draws every member of an array as one InstancedMesh with the array colour, and no per-entity meshes', async () => {
    const document = arrayDocument([10, 10, 10]);
    useStore.setState({ document });
    const { scene, unmount } = await mount(<Entities />);
    const meshes = drawn(scene);
    expect(meshes).toHaveLength(1);
    expect(meshes[0]?.count).toBe(1000);
    expect((meshes[0]?.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x3366cc);
    const table = decodedTransforms(Object.values(document.instanceArrays ?? {})[0]!)!;
    const matrix = new THREE.Matrix4();
    meshes[0]?.getMatrixAt(37, matrix);
    expect(new THREE.Vector3().setFromMatrixPosition(matrix).toArray()).toEqual([table[37 * 6], table[37 * 6 + 1], table[37 * 6 + 2]]);
    await unmount();
  });

  it('hides the members with their layer (document and viewport filter)', async () => {
    const document = arrayDocument([3, 3, 3]);
    const layerId = Object.values(document.instanceArrays ?? {})[0]!.layerId;
    useStore.setState({
      document: { ...document, layers: { ...document.layers, [layerId]: { ...document.layers[layerId]!, visible: false } } },
    });
    const hidden = await mount(<Entities />);
    expect(drawn(hidden.scene)).toHaveLength(0);
    await hidden.unmount();

    useStore.setState({ document });
    useViewportStore.setState({ hiddenLayerIds: new Set([layerId]) });
    const filtered = await mount(<Entities />);
    expect(drawn(filtered.scene)).toHaveLength(0);
    await filtered.unmount();
  });

  function clickOf(mesh: THREE.InstancedMesh | undefined): (e: unknown) => void {
    return (mesh as unknown as { __r3f: { props: { onClick: (e: unknown) => void } } }).__r3f.props.onClick;
  }
  const hit = (instanceId: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    instanceId,
    point: new THREE.Vector3(),
    stopPropagation: vi.fn(),
    nativeEvent: {},
    ...extra,
  });
  const tintOf = (mesh: THREE.InstancedMesh, slot: number): number[] => {
    const color = new THREE.Color();
    mesh.getColorAt(slot, color);
    return [color.r, color.g, color.b];
  };

  it('a click on a member selects it (shift toggles it in); entities keep working beside it', async () => {
    const base = arrayDocument([4, 1, 1]);
    const arrayId = Object.keys(base.instanceArrays ?? {})[0]!;
    useStore.setState({ document: base });
    const { scene, unmount } = await mount(<Entities />);
    const mesh = drawn(scene).find((candidate) => candidate.userData['arrayId'] === arrayId);
    expect(mesh).toBeDefined();
    const event = hit(2);
    clickOf(mesh)(event);
    expect(event['stopPropagation']).toHaveBeenCalled();
    expect(useStore.getState().document.selection).toEqual([instanceMemberId(arrayId, 2)]);
    clickOf(mesh)(hit(0, { nativeEvent: { shiftKey: true } }));
    expect(useStore.getState().document.selection).toEqual([instanceMemberId(arrayId, 2), instanceMemberId(arrayId, 0)]);
    clickOf(mesh)(hit(2, { nativeEvent: { ctrlKey: true } }));
    expect(useStore.getState().document.selection).toEqual([instanceMemberId(arrayId, 0)]);
    await unmount();
  });

  it('tints the selected member and the hovered one; nothing is tinted without a selection', async () => {
    const base = arrayDocument([4, 1, 1]);
    const arrayId = Object.keys(base.instanceArrays ?? {})[0]!;
    useStore.setState({ document: base });
    const { scene, unmount } = await mount(<Entities />);
    const mesh = drawn(scene).find((candidate) => candidate.userData['arrayId'] === arrayId)!;
    expect(tintOf(mesh, 0)).toEqual([1, 1, 1]);
    await act(async () => useStore.getState().select([instanceMemberId(arrayId, 1)]));
    expect(tintOf(mesh, 1)).toEqual([SELECTED_TINT[0], SELECTED_TINT[1], SELECTED_TINT[2]].map(Math.fround));
    expect(tintOf(mesh, 0)).toEqual([1, 1, 1]);
    const onMove = (mesh as unknown as { __r3f: { props: { onPointerMove: (e: unknown) => void; onPointerOut: () => void } } }).__r3f.props;
    await act(async () => onMove.onPointerMove(hit(3)));
    expect(tintOf(mesh, 3)).toEqual([HOVER_TINT[0], HOVER_TINT[1], HOVER_TINT[2]].map(Math.fround));
    await act(async () => onMove.onPointerOut());
    expect(tintOf(mesh, 3)).toEqual([1, 1, 1]);
    await act(async () => useStore.getState().clearSelection());
    expect(tintOf(mesh, 1)).toEqual([1, 1, 1]);
    await unmount();
  });

  it('duplicate of a member selection copies it into an instance (array unchanged); delete and move dispatch with the member refs', async () => {
    const base = arrayDocument([3, 1, 1]);
    const arrayId = Object.keys(base.instanceArrays ?? {})[0]!;
    const member = instanceMemberId(arrayId, 1);
    useStore.setState({ liveStatus: 'disconnected' });
    useStore.setState({ document: execute(base, 'set_selection', { ids: [member] }).document });
    const before = useStore.getState().document;
    const dispatch = vi.spyOn(useStore.getState(), 'dispatch');
    duplicateSelection();
    expect(dispatch).toHaveBeenCalledWith('duplicate_entities', { ids: [member], offset: [3.5, 0, 0] }, { selectAffected: true });
    dispatch.mockRestore();
    const copied = useStore.getState().document;
    expect(copied.instanceArrays).toBe(before.instanceArrays);
    expect(copied.entities[copied.selection[0] as string]).toMatchObject({ kind: 'instance', position: [13.5, 0, 0] });
    useStore.setState({ document: before });
    moveSelection([5, 0, 0]);
    const moved = useStore.getState().document;
    expect(moved.instanceArrays?.[arrayId]?.omitted).toEqual([1]);
    const [newId] = moved.selection;
    expect(moved.entities[newId as string]).toMatchObject({ kind: 'instance', position: [15, 0, 0] });
    // a held arrow key keeps nudging: the selection now names the detached instance
    moveSelection([5, 0, 0], { joinPrevious: true });
    expect(useStore.getState().document.entities[newId as string]?.position).toEqual([20, 0, 0]);
    useStore.setState({ document: execute(base, 'set_selection', { ids: [member, instanceMemberId(arrayId, 2)] }).document });
    deleteSelection();
    const after = useStore.getState().document;
    expect(after.instanceArrays?.[arrayId]).toMatchObject({ count: 3, omitted: [1, 2] });
    expect(after.selection).toEqual([]);
  });

  it('draws only the present members of an array with omitted rows', async () => {
    const base = arrayDocument([4, 1, 1]);
    const arrayId = Object.keys(base.instanceArrays ?? {})[0]!;
    const document = execute(base, 'delete_entities', { ids: [instanceMemberId(arrayId, 0), instanceMemberId(arrayId, 2)] }).document;
    useStore.setState({ document });
    const { scene, unmount } = await mount(<Entities />);
    const meshes = drawn(scene);
    expect(meshes.reduce((sum, mesh) => sum + mesh.count, 0)).toBe(2);
    const matrix = new THREE.Matrix4();
    meshes[0]?.getMatrixAt(0, matrix);
    expect(new THREE.Vector3().setFromMatrixPosition(matrix).x).toBe(10);
    await unmount();
  });

  it('a member of a locked layer is not edited', async () => {
    const base = arrayDocument([2, 1, 1]);
    const arrayId = Object.keys(base.instanceArrays ?? {})[0]!;
    const layerId = base.instanceArrays?.[arrayId]?.layerId as string;
    const locked = { ...base, layers: { ...base.layers, [layerId]: { ...base.layers[layerId]!, locked: true } } };
    useStore.setState({ document: execute(locked, 'set_selection', { ids: [instanceMemberId(arrayId, 0)] }).document });
    const before = useStore.getState().document;
    deleteSelection();
    expect(useStore.getState().document).toBe(before);
  });

  it('draws the nested instances of an array component as extra solids', async () => {
    let doc = createEmptyDocument();
    doc = execute(doc, 'add_box', { size: [2, 2, 2] }).document;
    doc = execute(doc, 'create_component', { name: 'Leaf', entityIds: doc.order, componentId: 'leaf' }).document;
    doc = execute(doc, 'insert_instance', { componentId: 'leaf', position: [5, 0, 0] }).document;
    doc = execute(doc, 'create_component', { name: 'Holder', entityIds: doc.order, componentId: 'holder' }).document;
    doc = execute(doc, 'add_instance_array', { componentId: 'holder', counts: [3, 1, 1], step: [20, 0, 0] }).document;
    useStore.setState({ document: doc });
    const { scene, unmount } = await mount(<Entities />);
    const meshes = drawn(scene);
    expect(meshes).toHaveLength(2);
    expect(meshes.every((mesh) => mesh.count === 3)).toBe(true);
    const matrix = new THREE.Matrix4();
    meshes[0]?.getMatrixAt(1, matrix);
    expect(new THREE.Vector3().setFromMatrixPosition(matrix).x).toBe(20);
    const reach = meshes.map(
      (mesh) => new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute).max.x,
    );
    expect(Math.max(...reach)).toBeGreaterThan(5);
    await unmount();
  });
});
