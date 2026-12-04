import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { UniqueBatch, batchableGeometry } from '@ui/viewport/3d/plant/plantUniqueBatch';
import { uniqueMembersByClass } from '@ui/viewport/3d/plant/plantBatchPlan';
import { planScene } from '@core/geometry/renderPlan';

function boxes(count: number): { doc: CadDocument; ids: string[] } {
  let doc = createEmptyDocument();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const result = execute(doc, 'add_box', { size: [1, 1, 1 + i * 0.1], position: [i * 3, 0, 0] });
    doc = result.document;
    ids.push(result.affected[0] ?? '');
  }
  return { doc, ids };
}

const visibleIds = (batch: UniqueBatch): string[] => batch.entityAt.filter((_, instanceId) => batch.mesh.getVisibleAt(instanceId));

describe('UniqueBatch', () => {
  const { doc, ids } = boxes(4);
  const entities = doc.entities as Record<string, Entity>;
  const all = { members: [0, 1, 2, 3], ids, prototypes: ids.map((id) => `p-${id}`) };

  it('holds every unique instance, hidden, and shows exactly what each plan draws', () => {
    const batch = new UniqueBatch(new THREE.MeshStandardMaterial(), all, entities);
    expect(batch.mesh.instanceCount).toBe(4);
    expect(visibleIds(batch)).toEqual([]);
    batch.sync([0, 2], [ids[0] as string, ids[2] as string], ['', ''], entities);
    expect(visibleIds(batch)).toEqual([ids[0], ids[2]]);
    batch.sync([2, 3], [ids[2] as string, ids[3] as string], ['', ''], entities);
    expect(visibleIds(batch)).toEqual([ids[2], ids[3]]);
    batch.dispose();
  });

  it('adds an instance the scene did not list, growing its buffers', () => {
    const batch = new UniqueBatch(new THREE.MeshStandardMaterial(), { members: [0], ids: [ids[0] as string], prototypes: ['a'] }, entities);
    const rest = ids.slice(1);
    for (let round = 0; round < 3; round++) batch.sync([0, 1, 2, 3], ids, ['a', ...rest.map((id) => `p-${id}`)], entities);
    expect(batch.mesh.instanceCount).toBe(4);
    expect(visibleIds(batch)).toEqual(ids);
    batch.dispose();
  });

  it('picks only drawn candidates, on their own geometry, and reports the instance', () => {
    const batch = new UniqueBatch(new THREE.MeshStandardMaterial(), all, entities);
    batch.sync([1], [ids[1] as string], [''], entities);
    batch.mesh.updateMatrixWorld();
    const raycast = batch.raycaster(() => [0, 1, 2, 3]);
    const shoot = (x: number): THREE.Intersection[] => {
      const raycaster = new THREE.Raycaster(new THREE.Vector3(x, -10, 0), new THREE.Vector3(0, 1, 0));
      const hits: THREE.Intersection[] = [];
      raycast(raycaster, hits);
      return hits;
    };
    const hits = shoot(3);
    expect(hits.length).toBeGreaterThan(0);
    expect(batch.entityAt[hits[0]?.instanceId ?? -1]).toBe(ids[1]);
    expect(hits[0]?.point.y).toBeCloseTo(-0.5, 6);
    expect(shoot(0)).toEqual([]);
    expect(shoot(100)).toEqual([]);
    batch.dispose();
  });

  it('paints every instance', () => {
    const batch = new UniqueBatch(new THREE.MeshStandardMaterial(), all, entities);
    batch.paint((id, target) => target.set(id === ids[0] ? '#ff0000' : '#00ff00'));
    const colour = new THREE.Color();
    batch.mesh.getColorAt(0, colour);
    expect(colour.r).toBeCloseTo(1, 6);
    batch.mesh.getColorAt(1, colour);
    expect(colour.g).toBeCloseTo(1, 6);
    batch.dispose();
  });
});

describe('batchableGeometry', () => {
  it('normalises any geometry to Float32 position + normal and a Uint32 index', () => {
    const soup = new THREE.BoxGeometry().toNonIndexed();
    soup.deleteAttribute('normal');
    const out = batchableGeometry(soup);
    expect(out.getAttribute('normal')?.count).toBe(out.getAttribute('position')?.count);
    expect(out.index?.array).toBeInstanceOf(Uint32Array);
    expect(out.getAttribute('uv')).toBeUndefined();
    expect(batchableGeometry(new THREE.BufferGeometry()).getAttribute('position')).toBeUndefined();
  });
});

describe('uniqueMembersByClass', () => {
  it('lists the covered single-instance prototypes per material class', () => {
    const { doc: twin, ids: twinIds } = boxes(3);
    const scene = planScene(twin);
    const byClass = uniqueMembersByClass(scene, new Set(twinIds.slice(0, 2)));
    const listed = [...byClass.values()].flatMap((entry) => entry.ids);
    expect(listed.sort()).toEqual(twinIds.slice(0, 2).sort());
  });
});
