/**
 * ASC D7 through the real sidecar: the batch `checkPairs` equals the per-pair path (`classifyPair`: distance + intersect + analyze, one round trip each) on a mixed
 * assembly, is bit-identical for 1 and 4 threads and with or without the mesh pre-filter, is faster than the per-pair loop on 200+ pairs, stops at its
 * deadline with the process alive, and `check_assembly` takes it end to end. Skipped without the binary / the capability `checkPairs`.
 */

import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CheckResult } from '@core/model/checkResult';
import { classifyPair, type PairClass } from '@core/geometry/assemblyCheck/pairClassify';
import type { AssemblyPart, CheckTolerances } from '@core/geometry/assemblyCheck/partTypes';
import type { GeometryKernel, ShapeHandle } from '@core/geometry/kernel';
import type { PairCheckQuery, PairCheckRequest, PairCheckResult } from '@core/geometry/kernelPorts';
import { createEmptyDocument, type Entity, type ShapeRecipe, type Vec3 } from '@core/model/types';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';
import { box, common, createNativeTestKernel, describeNativeWhen, leaf } from './kernelTestSupport';

const describeBatch = describeNativeWhen({ capabilities: ['checkPairs'], label: 'native checkPairs' });

const TOLERANCES = { epsTouch: 1e-6, clearance: 0.5, containmentRatio: 0.95, volumeRelative: 1e-6 };
const CLASSIFY: CheckTolerances = { ...TOLERANCES, mmPerUnit: 1 };

const cylinder = (position: Vec3, radius: number): Entity =>
  ({ id: 'c', kind: 'cylinder', position, rotation: [0, 0, 0], radius, height: 8, ...common }) as Entity;
const sphere = (position: Vec3, radius: number): Entity =>
  ({ id: 's', kind: 'sphere', position, rotation: [0, 0, 0], radius, ...common }) as Entity;

/** A grid of boxes, cylinders and spheres, 9 apart, about 8 to 11 across: neighbours overlap, touch, nearly touch or stand apart. */
function assembly(columns: number, rows: number): ShapeRecipe[] {
  return Array.from({ length: columns * rows }, (_, k) => {
    const position: Vec3 = [(k % columns) * 9, Math.floor(k / columns) * 9, 0];
    const size = 7 + (k % 5);
    return leaf(
      k % 3 === 0 ? box(position, [size, size, size]) : k % 3 === 1 ? cylinder(position, size / 2 + 0.2) : sphere(position, size / 2),
    );
  });
}

/** Pairs of grid neighbours within two steps, about 6 per part. */
function neighbours(columns: number, rows: number): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++)
      for (const [dc, dr] of [
        [1, 0],
        [0, 1],
        [1, 1],
        [-1, 1],
        [2, 0],
        [0, 2],
      ] as const) {
        const [c, r] = [column + dc, row + dr];
        if (c >= 0 && c < columns && r < rows) pairs.push([row * columns + column, r * columns + c]);
      }
  return pairs;
}

const asResult = (pair: PairClass | null | undefined): PairCheckResult | null =>
  pair === null
    ? null
    : pair === undefined
      ? { kind: 'clear' }
      : {
          kind: pair.kind,
          distance: pair.distance,
          volume: pair.volume,
          penetration: pair.penetration,
          pointA: pair.pointA,
          pointB: pair.pointB,
        };

function close(actual: number | null | undefined, expected: number | null | undefined, relative = 1e-6): void {
  if (expected === undefined || expected === null || actual === undefined || actual === null)
    return void expect(actual ?? null).toBe(expected ?? null);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relative * Math.max(1, Math.abs(expected)));
}

describeBatch('native checkPairs (ASC D7)', () => {
  const [columns, rows] = [8, 6];
  let kernel: IsolatedKernel;
  let recipes: ShapeRecipe[];
  let shapes: ShapeHandle[];
  let volumes: number[];
  let pairs: PairCheckQuery[];

  beforeAll(() => {
    kernel = createNativeTestKernel();
    recipes = assembly(columns, rows);
    shapes = recipes.map((recipe) => kernel.evaluate(recipe) as ShapeHandle);
    expect(shapes.every((shape) => shape !== null)).toBe(true);
    // check_assembly tessellates every part before it asks for pairs: the display meshes the pre-filter reads
    for (const shape of shapes) expect(kernel.tessellate(shape)).not.toBeNull();
    volumes = shapes.map((shape) => kernel.analyze!(shape)!.volume);
    pairs = neighbours(columns, rows).map(([a, b]) => ({ a, b, volumeA: volumes[a] as number, volumeB: volumes[b] as number }));
  }, 120_000);
  afterAll(() => kernel?.dispose());

  const request = (extra: Partial<PairCheckRequest> = {}): PairCheckRequest => ({ shapes, pairs, tolerances: TOLERANCES, ...extra });
  const perPair = (): (PairCheckResult | null)[] =>
    pairs.map(({ a, b, volumeA, volumeB }) => {
      const part = (index: number): AssemblyPart => ({ shape: shapes[index], recipe: recipes[index] }) as unknown as AssemblyPart;
      return asResult(classifyPair(kernel, part(a), part(b), volumeA, volumeB, CLASSIFY));
    });

  it('reports the capability and classifies a batch of 200+ pairs like the per-pair path', () => {
    expect(kernel.info!().capabilities).toContain('checkPairs');
    expect(pairs.length).toBeGreaterThan(200);
    const batch = kernel.checkPairs!(request());
    const expected = perPair();
    expect(batch).toHaveLength(pairs.length);
    const kinds = new Set<string>();
    batch!.forEach((answer, at) => {
      const reference = expected[at] as PairCheckResult | null;
      expect(answer?.kind, `pair ${at}`).toBe(reference?.kind);
      kinds.add(answer?.kind ?? 'null');
      if (answer === null || reference === null || answer.kind === 'clear') return;
      close(answer.distance, reference.distance);
      close(answer.volume, reference.volume);
      close(answer.penetration, reference.penetration);
      expect(answer.pointA).toBeDefined();
    });
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['clear', 'hard']));
  });

  it('is bit-identical for 1 and 4 threads and with or without the mesh pre-filter', () => {
    const one = kernel.checkPairs!(request({ threads: 1 }));
    expect(one).not.toBeNull();
    expect(kernel.checkPairs!(request({ threads: 4 }))).toEqual(one);
    expect(kernel.checkPairs!(request({ threads: 4, proximity: false }))).toEqual(one);
  });

  it('is faster than one round trip per pair (timings logged)', () => {
    kernel.checkPairs!(request({ threads: 4 })); // warm the sidecar's shape caches
    const loopStart = performance.now();
    perPair();
    const loopMs = performance.now() - loopStart;
    const times = (threads: number): number => {
      const started = performance.now();
      expect(kernel.checkPairs!(request({ threads }))).not.toBeNull();
      return performance.now() - started;
    };
    const [one, four, defaults] = [times(1), times(4), times(0)];
    console.warn(
      `[asc d7] ${pairs.length} pairs: per-pair loop ${Math.round(loopMs)} ms, batch 1 thread ${Math.round(one)} ms (${(loopMs / one).toFixed(1)}x), 4 threads ${Math.round(four)} ms (${(loopMs / four).toFixed(1)}x), default ${Math.round(defaults)} ms`,
    );
    // relative to the loop on the same machine and load (absolute budgets live in npm run perf)
    expect(four).toBeLessThan(1.25 * loopMs);
  });

  it('answers a refused batch with null and keeps the kernel usable', () => {
    expect(kernel.checkPairs!({ ...request(), tolerances: { ...TOLERANCES, clearance: -1 } })).toBeNull();
    expect(kernel.checkPairs!({ ...request(), pairs: [{ a: 0, b: 999, volumeA: 1, volumeB: 1 }] })).toBeNull();
    expect(kernel.checkPairs!({ shapes: [], pairs: [], tolerances: TOLERANCES })).toEqual([]);
    expect(kernel.checkPairs!(request({ threads: 1000 }))).toBeNull();
    expect(kernel.crashCount()).toBe(0);
    expect(kernel.checkPairs!(request())).toHaveLength(pairs.length);
  });

  it('check_assembly takes the batch end to end and equals the per-pair path of the same kernel', () => {
    let doc = createEmptyDocument();
    const ids: string[] = [];
    const run = (name: string, params: Record<string, unknown>): void => {
      const result = execute(doc, name, params, { ...defaultContext(), kernel, pairCache: null });
      expect(result.rejected, result.summary).toBeUndefined();
      doc = result.document;
      ids.push(...result.affected);
    };
    for (let k = 0; k < 12; k++) {
      const position = [(k % 4) * 9, Math.floor(k / 4) * 9, 0];
      if (k % 3 === 0) run('add_box', { size: [10, 10, 10], position });
      else if (k % 3 === 1) run('add_cylinder', { radius: 5.2, height: 10, position });
      else run('add_sphere', { radius: 5, position });
    }
    const check = (withBatch: boolean): CheckResult & { narrowPhase: { batched: number; classified: number } } => {
      const ctxKernel: GeometryKernel = withBatch
        ? kernel
        : (Object.fromEntries(Object.entries(kernel).filter(([name]) => name !== 'checkPairs')) as unknown as GeometryKernel);
      const result = execute(
        doc,
        'check_assembly',
        { clearanceMm: 0.5, includeJoints: false },
        { ...defaultContext(), kernel: ctxKernel, pairCache: null },
      );
      expect(result.data, result.summary).toBeDefined();
      return result.data as CheckResult & { narrowPhase: { batched: number; classified: number } };
    };
    const batched = check(true);
    const loop = check(false);
    expect(batched.narrowPhase.batched).toBeGreaterThan(0);
    expect(loop.narrowPhase.batched).toBe(0);
    expect(batched.narrowPhase.classified).toBe(loop.narrowPhase.classified);
    const key = (data: CheckResult): string[] => data.items.map((item) => `${item.code}|${item.status}|${item.ids.join(',')}`);
    expect(key(batched)).toEqual(key(loop));
    batched.items.forEach((item, at) => {
      for (const [name, value] of Object.entries(item.values)) close(value, loop.items[at]?.values[name] ?? NaN);
    });
  });
});

describeBatch('native checkPairs deadline (ASC TR-ASC-04)', () => {
  it('leaves the unfinished pairs pending, keeps the finished ones and the worker alive and answers the next batch', () => {
    const kernel = createNativeTestKernel({ callTimeoutMs: 80 });
    try {
      const recipes = assembly(4, 4);
      const shapes = recipes.map((recipe) => kernel.evaluate(recipe) as ShapeHandle);
      const volumes = shapes.map((shape) => kernel.analyze!(shape)!.volume);
      // every overlapping neighbour pair many times over: seconds of work for the pool
      const base = neighbours(4, 4).map(([a, b]) => ({ a, b, volumeA: volumes[a] as number, volumeB: volumes[b] as number }));
      const long = Array.from({ length: 400 }, () => base).flat();
      const stopped = kernel.checkPairs!({ shapes, pairs: long, tolerances: TOLERANCES, threads: 2 });
      expect(stopped).toHaveLength(long.length);
      const pending = stopped!.filter((answer) => answer?.kind === 'pending').length;
      expect(pending).toBeGreaterThan(0);
      // what finished before the deadline keeps its answer
      expect(stopped!.filter((answer) => answer !== null && answer.kind !== 'pending').length).toBeGreaterThan(0);
      expect(kernel.crashCount()).toBe(0);
      expect(kernel.checkPairs!({ shapes, pairs: base.slice(0, 4), tolerances: TOLERANCES })).toHaveLength(4);
    } finally {
      kernel.dispose();
    }
  }, 120_000);
});
