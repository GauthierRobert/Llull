/**
 * VC-COR-17 (docs/physics/13-corrosion-compatibility, RS1 RS-6): `find_contacts` through the native broad phase (`llull-compute bvh` behind
 * `ctx.spatialIndex`) against the TypeScript reference (`tsSpatialIndex`) on seeded box assemblies and one model-scale assembly. Acceptance:
 * identical candidate pair set (the inflated-AABB `boxQuery` pairs) and identical `find_contacts` output. Native runs need llull-compute
 * (cargo build -p llull-compute --release in solver/, or LLULL_COMPUTE) and are skipped with a logged reason otherwise.
 * Timing is logged on every native run (no gate): wall time of `find_contacts` per side, in ms.
 */

import { describe, expect, it, vi } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { packBoxes } from '@core/geometry/instanceBvh';
import { tsSpatialIndex, type SpatialIndexPort } from '@core/geometry/spatialIndex';
import { createEmptyDocument, type CadDocument, type Entity, type Vec3 } from '@core/model/types';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { createNativeSpatialIndex } from '../src/native/spatialIndexPort';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null)
  console.warn('findContactsNative: llull-compute not built (cargo build -p llull-compute --release in solver/): native runs skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

const TOLERANCE = { value: 0.1, unit: 'mm' } as const;
const REACH = 0.1 * 4;

function rng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

/** `count` seeded boxes (sides 5..25 mm) in a cube whose side keeps ~2 neighbours per box; a fifth are snapped flush to a grid so faces touch. */
function assembly(count: number, seed: number): { doc: CadDocument; boxes: { min: Vec3; max: Vec3 }[] } {
  const base = execute(createEmptyDocument(), 'add_box', { size: [10, 10, 10], anchor: 'min', position: [0, 0, 0] });
  const prototype = base.document.entities[base.affected[0] ?? ''] as Entity;
  const next = rng(seed);
  const side = Math.cbrt(count) * 30;
  const entities: Record<string, Entity> = {};
  const order: string[] = [];
  const boxes: { min: Vec3; max: Vec3 }[] = [];
  for (let i = 0; i < count; i++) {
    const snap = i % 5 === 0;
    const size: Vec3 = snap ? [10, 10, 10] : [5 + next() * 20, 5 + next() * 20, 5 + next() * 20];
    const at = (): number => (snap ? Math.floor((next() * side) / 10) * 10 : next() * side);
    const min: Vec3 = [at(), at(), at()];
    const id = `part-${String(i).padStart(6, '0')}`;
    entities[id] = { ...prototype, id, position: min, size } as Entity;
    order.push(id);
    boxes.push({ min, max: [min[0] + size[0], min[1] + size[1], min[2] + size[2]] });
  }
  return { doc: { ...createEmptyDocument(), entities, order }, boxes };
}

/** Candidate pairs "i-j" (i < j) of the inflated AABBs, queried through `port`. */
function candidatePairs(port: SpatialIndexPort, boxes: readonly { min: Vec3; max: Vec3 }[]): string[] {
  const inflated = boxes.map(({ min, max }) => ({
    min: [min[0] - REACH, min[1] - REACH, min[2] - REACH] as Vec3,
    max: [max[0] + REACH, max[1] + REACH, max[2] + REACH] as Vec3,
  }));
  const bvh = port.build(packBoxes(inflated));
  const pairs: string[] = [];
  inflated.forEach((box, index) => {
    for (const other of bvh.boxQuery(box.min, box.max)) if (other > index) pairs.push(`${index}-${other}`);
  });
  return pairs.sort();
}

const timed = <T>(run: () => T): { value: T; ms: number } => {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
};

describe('find_contacts broad phase, native vs reference (VC-COR-17)', () => {
  const port = (): SpatialIndexPort => createNativeSpatialIndex(BINARY as string, process.env, { minBoxes: 0 });
  const params = { tolerance: TOLERANCE, nearMissFactor: 4 };

  native.each([200, 1_000, 5_000])('seeded assembly of %i boxes: identical candidate pairs and find_contacts output', (count) => {
    const { doc, boxes } = assembly(count, count + 17);
    const warn = vi.spyOn(console, 'warn');
    expect(candidatePairs(port(), boxes)).toEqual(candidatePairs(tsSpatialIndex, boxes));
    const reference = timed(() => execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: tsSpatialIndex }));
    const viaNative = timed(() => execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: port() }));
    expect(warn, 'the native tree was used, not the fallback').not.toHaveBeenCalled();
    warn.mockRestore();
    expect(viaNative.value.summary).toBe(reference.value.summary);
    expect(viaNative.value.data).toEqual(reference.value.data);
    const found = reference.value.data as { pairs: unknown[]; nearMisses: unknown[] };
    expect(found.pairs.length, 'the assembly has contacts to compare').toBeGreaterThan(0);
    console.warn(
      `VC-COR-17 n=${count}: ${found.pairs.length} contacts, ${found.nearMisses.length} near misses; find_contacts reference ${reference.ms.toFixed(0)} ms, native ${viaNative.ms.toFixed(0)} ms`,
    );
  });

  native(
    'model-scale assembly of 100000 boxes: identical candidate pairs and find_contacts output',
    () => {
      const { doc, boxes } = assembly(100_000, 4242);
      const warn = vi.spyOn(console, 'warn');
      const referencePairs = timed(() => candidatePairs(tsSpatialIndex, boxes));
      const nativePairs = timed(() => candidatePairs(port(), boxes));
      expect(nativePairs.value).toEqual(referencePairs.value);
      const reference = timed(() => execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: tsSpatialIndex }));
      const viaNative = timed(() => execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: port() }));
      expect(warn.mock.calls.filter((call) => String(call[0]).includes('native'))).toEqual([]);
      warn.mockRestore();
      expect(viaNative.value.summary).toBe(reference.value.summary);
      expect(viaNative.value.data).toEqual(reference.value.data);
      console.warn(
        `VC-COR-17 n=100000: ${referencePairs.value.length} candidate pairs; find_contacts reference ${reference.ms.toFixed(0)} ms, native ${viaNative.ms.toFixed(0)} ms`,
      );
    },
    600_000,
  );

  it('a missing binary answers with the reference result', () => {
    const { doc } = assembly(200, 9);
    const missing = createNativeSpatialIndex('/no/such/llull-compute', process.env, { minBoxes: 0 });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const viaMissing = execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: missing });
    const reference = execute(doc, 'find_contacts', params, { ...defaultContext(), spatialIndex: tsSpatialIndex });
    expect(viaMissing.data).toEqual(reference.data);
    vi.restoreAllMocks();
  });
});
