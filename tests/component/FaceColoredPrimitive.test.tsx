import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { execute } from '@core/commands/registry';
import type { CadDocument, Entity } from '@core/model/types';
import { useStore } from '@ui/store';
import { groupEntitiesForInstancing } from '@ui/viewport/3d/grouping';
import { isPlantBatchable } from '@ui/viewport/3d/plant/plantBatchPlan';
import { hasPrimitiveFaceColors } from '@ui/viewport/3d/entities/primitiveFaceColoring';
import { resetStore } from '../helpers/componentEntities';
import { liveSnapshot, localDispatch } from '../helpers/storeTestHelpers';

/** The shell is replaced by a recorder: what the branch hands it (geometry, vertexColors) is what reaches the GPU. */
const shells = vi.hoisted(() => ({ calls: [] as Array<{ geometry: THREE.BufferGeometry; vertexColors: boolean; entityId: string }> }));
vi.mock('@ui/viewport/3d/entities/SolidMeshShell', () => ({
  SolidMeshShell: (props: { geometry: THREE.BufferGeometry; vertexColors?: boolean; entity: { id: string } }): null => {
    shells.calls.push({ geometry: props.geometry, vertexColors: props.vertexColors === true, entityId: props.entity.id });
    return null;
  },
}));

import { SOLID_MESHES } from '@ui/viewport/3d/entities/solidMeshes';

const RED = '#ff0000';
const UNIT_RED = new THREE.Color(RED);

function entityOf(doc: CadDocument, id: string): Entity {
  const entity = doc.entities[id];
  if (entity === undefined) throw new Error(`no entity ${id}`);
  return entity;
}

/** Entities of the store; a box coloured on its top face (+Z) when `colour`. */
function addBox(size: [number, number, number], colour: boolean): string {
  const id = localDispatch('add_box', { size }).affected[0] as string;
  if (colour) localDispatch('set_face_color', { id, faceNear: [[0, 0, size[2] / 2]], color: RED });
  return id;
}

/** Share of red triangles among the triangles lying in the top plane (z = max), and among all the others. */
function redShare(geometry: THREE.BufferGeometry): { top: number; other: number } {
  const position = geometry.getAttribute('position');
  const color = geometry.getAttribute('color');
  let zMax = -Infinity;
  for (let i = 0; i < position.count; i++) zMax = Math.max(zMax, position.getZ(i));
  const tally = { top: [0, 0], other: [0, 0] };
  for (let t = 0; t + 2 < position.count; t += 3) {
    const flat = [0, 1, 2].every((k) => Math.abs(position.getZ(t + k) - zMax) < 1e-6);
    const bucket = flat ? tally.top : tally.other;
    bucket[1] = (bucket[1] ?? 0) + 1;
    if (Math.abs((color?.getX(t) ?? 0) - UNIT_RED.r) < 1e-4 && (color?.getY(t) ?? 1) < 1e-4) bucket[0] = (bucket[0] ?? 0) + 1;
  }
  return { top: (tally.top[0] ?? 0) / (tally.top[1] || 1), other: (tally.other[0] ?? 0) / (tally.other[1] || 1) };
}

function renderBox(id: string): ReturnType<typeof render> {
  const entity = entityOf(useStore.getState().document, id);
  const Branch = SOLID_MESHES.box as unknown as (props: Record<string, unknown>) => React.ReactElement | null;
  return render(<Branch entity={entity} selected={false} onSelect={() => undefined} />);
}

describe('per-face coloured primitives in the viewport (FC-VIEW)', () => {
  beforeEach(() => {
    resetStore();
    shells.calls.length = 0;
  });
  afterEach(cleanup);

  it('keeps coloured primitives out of the shared prototype paths: 20 plain boxes stay 1 draw call, the coloured one is its own mesh', () => {
    for (let i = 0; i < 20; i++) addBox([10, 20, 30], false);
    const coloured = addBox([10, 20, 30], true);
    const { entities, order } = useStore.getState().document;
    const all = order.map((id) => entities[id] as Entity);
    const batches = groupEntitiesForInstancing(all);
    expect(batches.size).toBe(1);
    const [batch] = batches.values();
    expect(batch?.entities).toHaveLength(20);
    expect(batch?.entities.some((e) => e.id === coloured)).toBe(false);
    const batched = new Set(batch?.entities.map((e) => e.id));
    const perEntity = all.filter((e) => !batched.has(e.id));
    expect(perEntity.map((e) => e.id)).toEqual([coloured]);
    // instanced draw calls + individually drawn meshes = 1 + 1 (before the split the prototype drew 1 and lost the colour)
    expect(batches.size + perEntity.length).toBe(2);
    const plain = entityOf(useStore.getState().document, order[0] as string);
    expect(hasPrimitiveFaceColors(plain)).toBe(false);
    expect(isPlantBatchable(plain)).toBe(true);
    expect(hasPrimitiveFaceColors(entityOf(useStore.getState().document, coloured))).toBe(true);
    expect(isPlantBatchable(entityOf(useStore.getState().document, coloured))).toBe(false);
  });

  it('draws a coloured box from its own tessellation with vertex colours on the coloured face only', () => {
    const id = addBox([10, 20, 30], true);
    renderBox(id);
    const call = shells.calls.at(-1);
    expect(call?.vertexColors).toBe(true);
    const share = redShare(call?.geometry as THREE.BufferGeometry);
    expect(share.top).toBe(1);
    expect(share.other).toBe(0);
  });

  it('draws an uncoloured box with the plain branch (no colour attribute)', () => {
    const id = addBox([10, 20, 30], false);
    renderBox(id);
    const call = shells.calls.at(-1);
    expect(call?.vertexColors).toBe(false);
    expect(call?.geometry.getAttribute('color')).toBeUndefined();
  });

  it('keeps the colour on the same face when the box is resized, and follows a set_face_color change', () => {
    const id = addBox([10, 20, 30], true);
    const view = renderBox(id);
    const before = shells.calls.at(-1)?.geometry as THREE.BufferGeometry;

    const resized = execute(useStore.getState().document, 'edit_step_params', {
      stepId: useStore.getState().document.featureHistory[0]?.id,
      params: { size: [40, 8, 5] },
    });
    useStore.getState().hydrateLiveDocument(liveSnapshot(resized.document));
    view.unmount();
    renderBox(id);
    const after = shells.calls.at(-1)?.geometry as THREE.BufferGeometry;
    expect(after).not.toBe(before);
    expect(after.getAttribute('position').count).toBe(before.getAttribute('position').count);
    after.computeBoundingBox();
    expect(after.boundingBox?.max.z).toBeCloseTo(2.5);
    expect(redShare(after)).toEqual({ top: 1, other: 0 });

    // a second colour on the bottom face changes the drawn colours
    localDispatch('set_face_color', { id, faceNear: [[0, 0, -2.5]], color: '#00ff00' });
    view.unmount();
    renderBox(id);
    const recoloured = shells.calls.at(-1)?.geometry as THREE.BufferGeometry;
    const colors = recoloured.getAttribute('color');
    const greens = Array.from({ length: colors.count }, (_, i) => colors.getY(i)).filter((g) => g > 0.9).length;
    expect(greens).toBeGreaterThan(0);
  });

  it('keeps its geometry on a move (placement lives on the shell)', () => {
    const id = addBox([10, 20, 30], true);
    const Branch = SOLID_MESHES.box as unknown as (props: Record<string, unknown>) => React.ReactElement | null;
    const entity = entityOf(useStore.getState().document, id);
    const view = render(<Branch entity={entity} selected={false} onSelect={() => undefined} />);
    const first = shells.calls.at(-1)?.geometry;
    view.rerender(<Branch entity={{ ...entity, position: [5, 5, 5] }} selected={false} onSelect={() => undefined} />);
    expect(shells.calls.at(-1)?.geometry).toBe(first);
  });
});
