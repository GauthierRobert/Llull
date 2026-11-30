import { describe, expect, it, vi } from 'vitest';
import { useStore } from '@ui/store';
import * as THREE from 'three';
import { INSTANCE_STRIDE } from '@core/model/instanceArray';
import { memberRaycast } from '@ui/viewport/3d/instanceArray/arrayPick';
import {
  PICK_INDEX_MIN_MEMBERS,
  SYNC_MAX_MEMBERS,
  bruteSphereSlots,
  buildSphereIndex,
  createSlotFinder,
  indexedSphereSlots,
} from '@ui/viewport/3d/instanceArray/arrayPickIndex';

/** Deterministic LCG in [0, 1). */
function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function grid(count: number): Float64Array {
  const table = new Float64Array(count * INSTANCE_STRIDE);
  const side = Math.ceil(Math.cbrt(count));
  for (let i = 0; i < count; i++) {
    table[i * INSTANCE_STRIDE] = (i % side) * 3;
    table[i * INSTANCE_STRIDE + 1] = (Math.floor(i / side) % side) * 3;
    table[i * INSTANCE_STRIDE + 2] = Math.floor(i / (side * side)) * 3;
  }
  return table;
}

type Ray = Parameters<typeof bruteSphereSlots>[3];

function randomRay(next: () => number, extent: number): Ray {
  const dir = new THREE.Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
  return { origin: [next() * extent, next() * extent, -5], direction: [dir.x, dir.y, 1 + dir.z] };
}

function meshOf(list: Uint32Array): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), list.length);
  for (let slot = 0; slot < list.length; slot++) {
    const at = (list[slot] ?? 0) * INSTANCE_STRIDE;
    mesh.setMatrixAt(
      slot,
      new THREE.Matrix4().makeTranslation(tableOf[0]?.[at] ?? 0, tableOf[0]?.[at + 1] ?? 0, tableOf[0]?.[at + 2] ?? 0),
    );
  }
  mesh.updateMatrixWorld();
  return mesh;
}
const tableOf: Float64Array[] = [];

describe('array member pick index', () => {
  const count = 5000;
  const table = grid(count);
  tableOf[0] = table;
  // Every member but each 7th (tombstone / hidden members are absent from the tier list).
  const members = Uint32Array.from({ length: count }, (_, i) => i).filter((i) => i % 7 !== 0);

  it('equals the linear scan on random rays', () => {
    const bvh = buildSphereIndex(table, count, 1.2);
    const next = rng(7);
    let hitRays = 0;
    for (let k = 0; k < 200; k++) {
      const ray = randomRay(next, 50);
      const expected = bruteSphereSlots(table, members, 1.2, ray);
      if (expected.length > 0) hitRays++;
      expect(indexedSphereSlots(bvh, table, members, 1.2, ray)).toEqual(expected);
    }
    expect(hitRays).toBeGreaterThan(20);
  });

  it('never returns a member absent from the tier list', () => {
    const find = createSlotFinder(table, count, members, 1.2);
    const slots = find({ origin: [0, 0, -5], direction: [0, 0, 1] });
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.every((slot) => (members[slot] ?? 0) % 7 !== 0)).toBe(true);
  });

  it('uses the linear scan below the index threshold and still picks above the old 100k cap', () => {
    const small = createSlotFinder(table, 100, members.subarray(0, 100), 1.2);
    expect(small({ origin: [0, 0, -5], direction: [0, 0, 1] })).toEqual(
      bruteSphereSlots(table, members.subarray(0, 100), 1.2, { origin: [0, 0, -5], direction: [0, 0, 1] }),
    );
    expect(PICK_INDEX_MIN_MEMBERS).toBeLessThan(count);
    const bigCount = 120_000;
    const bigTable = grid(bigCount);
    const bigMembers = Uint32Array.from({ length: bigCount }, (_, i) => i);
    const found = createSlotFinder(bigTable, bigCount, bigMembers, 1)({ origin: [0, 0, -5], direction: [0, 0, 1] });
    expect(found).toContain(0);
  });

  it('builds the index once per tier version (cached across rays, new per new members)', () => {
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, -5), new THREE.Vector3(0, 0, 1));
    const mesh = meshOf(members);
    const hits: THREE.Intersection[] = [];
    const pick = memberRaycast(table, count, members, 0.9);
    pick.call(mesh, raycaster, hits);
    pick.call(mesh, raycaster, hits);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length % 2).toBe(0);
    const first = hits[0]?.instanceId;
    expect(members[first ?? 0]).toBe(324);
    // a changed member list (array edit) is a new closure with its own index: member 324 omitted
    const edited = members.filter((m) => m !== 324);
    const after: THREE.Intersection[] = [];
    const editedMesh = meshOf(edited);
    memberRaycast(table, count, edited, 0.9).call(editedMesh, raycaster, after);
    expect(after.some((hit) => edited[hit.instanceId ?? 0] === 324)).toBe(false);
    expect(after.length).toBeGreaterThan(0);
  });

  it('above the sync limit answers nothing while indexing (status line), then picks', () => {
    vi.useFakeTimers();
    try {
      const n = SYNC_MAX_MEMBERS + 1000;
      const t = grid(n);
      const m = Uint32Array.from({ length: n }, (_, i) => i);
      const find = createSlotFinder(t, n, m, 1);
      const ray = { origin: [0, 0, -5], direction: [0, 0, 1] } as const;
      expect(find(ray)).toEqual([]);
      expect(useStore.getState().lastSummary ?? '').toContain('Indexing');
      vi.runAllTimers();
      expect(useStore.getState().lastSummary ?? '').toContain('ready');
      expect(find(ray)).toEqual(bruteSphereSlots(t, m, 1, ray));
      expect(find(ray)).toContain(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('perf note: build + ray query at 100k and 1M members', () => {
    for (const n of [100_000, 1_000_000]) {
      const t = grid(n);
      const m = new Uint32Array(n).map((_, i) => i);
      const t0 = performance.now();
      const bvh = buildSphereIndex(t, n, 1);
      const build = performance.now() - t0;
      const next = rng(3);
      const t1 = performance.now();
      for (let k = 0; k < 50; k++) indexedSphereSlots(bvh, t, m, 1, randomRay(next, Math.cbrt(n) * 3));
      console.warn(`pick index ${n}: build ${build.toFixed(0)} ms, query ${((performance.now() - t1) / 50).toFixed(3)} ms`);
      expect(bvh.count).toBe(n);
    }
  }, 120_000);
});
