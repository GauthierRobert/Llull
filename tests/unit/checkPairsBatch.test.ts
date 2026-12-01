/** ASC D7: `check_assembly` sends ONE `kernel.checkPairs` batch when the kernel has it, and keeps the per-pair path as the fallback (kernel-optional). */
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { CheckResult } from '@core/model/checkResult';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { PairCheckRequest, PairCheckResult } from '@core/geometry/kernelPorts';
import { classifyPair, type PairClass } from '@core/geometry/assemblyCheck/pairClassify';
import { createPairCache } from '@core/geometry/assemblyCheck/pairCache';
import { createPairEvaluator } from '@core/geometry/assemblyCheck/pairEvaluation';
import type { AssemblyPart } from '@core/geometry/assemblyCheck/partTypes';
import { type CadDocument, createEmptyDocument, type ShapeRecipe } from '@core/model/types';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await createManifoldKernel();
});

type Data = CheckResult & {
  narrowPhase: { candidates: number; classified: number; batched: number };
  symmetry: { pairsEvaluated: number; cacheHits: number };
};

const recipeOf = (handle: unknown): ShapeRecipe => (handle as { recipe: ShapeRecipe }).recipe;

const asResult = (pair: PairClass | null | undefined): PairCheckResult | null =>
  pair === null
    ? null
    : pair === undefined
      ? { kind: 'clear' }
      : {
          kind: pair.kind,
          distance: pair.distance,
          volume: pair.volume,
          penetration: Number.isFinite(pair.penetration) ? pair.penetration : null,
          pointA: pair.pointA,
          pointB: pair.pointB,
        };

interface Batched {
  readonly kernel: GeometryKernel;
  readonly requests: PairCheckRequest[];
  distances: () => number;
}

/** A kernel whose `checkPairs` classifies with the same TypeScript `classifyPair` the per-pair path runs (what the native op must agree with). */
function batching(
  answer: (request: PairCheckRequest, base: GeometryKernel) => ReturnType<NonNullable<GeometryKernel['checkPairs']>>,
  patch: Partial<GeometryKernel> = {},
): Batched {
  const requests: PairCheckRequest[] = [];
  let distances = 0;
  const wrapped: GeometryKernel = {
    ...kernel,
    supports: (op) => kernel.supports(op),
    evaluate: (recipe) => kernel.evaluate(recipe),
    tessellate: (shape, options) => kernel.tessellate(shape, options),
    topology: (shape) => kernel.topology(shape),
    exportStep: (shapes) => kernel.exportStep(shapes),
    ...(kernel.analyze === undefined ? {} : { analyze: (shape) => kernel.analyze?.(shape) ?? null }),
    distance: (a, b, max) => (distances++, kernel.distance?.(a, b, max) ?? null),
    info: () => ({ capabilities: ['analyze', 'distance', 'checkPairs'] }),
    checkPairs: (request) => (requests.push(request), answer(request, kernel)),
    ...patch,
  };
  return { kernel: wrapped, requests, distances: () => distances };
}

const sameClasses: Parameters<typeof batching>[0] = (request, base) =>
  request.pairs.map(({ a, b, volumeA, volumeB }) => {
    const [first, second] = [request.shapes[a], request.shapes[b]];
    const part = (shape: unknown): AssemblyPart => ({ shape, recipe: recipeOf(shape) }) as unknown as AssemblyPart;
    return asResult(classifyPair(base, part(first), part(second), volumeA, volumeB, { ...request.tolerances, mmPerUnit: 1 }));
  });

const withKernel = (k: GeometryKernel, extra: Partial<ExecutionContext> = {}): ExecutionContext => ({
  ...defaultContext(),
  kernel: k,
  pairCache: null,
  ...extra,
});

/** Boxes in a row: neighbours overlap (hard), the third is 1.5 from the second (clearance with clearanceMm 2), the fourth is far. */
function row(): CadDocument {
  let doc = createEmptyDocument();
  for (const x of [0, 8, 19.5, 100]) {
    const result = execute(doc, 'add_box', { size: [10, 10, 10], position: [x, 0, 0] }, withKernel(kernel));
    expect(result.rejected, result.summary).toBeUndefined();
    doc = result.document;
  }
  return doc;
}

const check = (doc: CadDocument, ctx: ExecutionContext, params: Record<string, unknown> = {}): Data => {
  const result = execute(doc, 'check_assembly', { clearanceMm: 2, ...params }, ctx);
  expect(result.data, result.summary).toBeDefined();
  return result.data as Data;
};

const summary = (data: Data): string[] =>
  data.items.map(
    (item) => `${item.code}|${item.status}|${item.ids.join(',')}|${JSON.stringify(item.values)}|${JSON.stringify(item.witness)}`,
  );

describe('check_assembly through kernel.checkPairs (ASC D7)', () => {
  it('sends the candidate pairs in ONE batch, shares the shapes, and never touches the per-pair path', () => {
    const batch = batching(sameClasses);
    const data = check(row(), withKernel(batch.kernel));
    expect(batch.requests).toHaveLength(1);
    const [request] = batch.requests;
    expect(request?.shapes).toHaveLength(3);
    expect(request?.pairs.length).toBeGreaterThanOrEqual(2);
    expect(request?.tolerances).toMatchObject({ clearance: 2 });
    expect(batch.distances()).toBe(0);
    expect(data.narrowPhase.batched).toBe(request?.pairs.length);
    expect(data.items.map((item) => item.code)).toContain('FPR_PAIR_HARD');
    expect(data.items.map((item) => item.code)).toContain('FPR_PAIR_CLEARANCE');
  });

  it('gives the items of the per-pair path (same classes, values and witness points)', () => {
    const doc = row();
    const perPair = check(doc, withKernel(kernel));
    const batched = check(doc, withKernel(batching(sameClasses).kernel));
    expect(summary(batched)).toEqual(summary(perPair));
    expect(perPair.narrowPhase.batched).toBe(0);
    expect(batched.narrowPhase.batched).toBeGreaterThan(0);
  });

  it('falls back to the per-pair path when the batch answers null, a wrong count, or the capability is missing', () => {
    const doc = row();
    const expected = summary(check(doc, withKernel(kernel)));
    for (const batch of [
      batching(() => null),
      batching(() => []),
      batching(sameClasses, { info: () => ({ capabilities: ['analyze', 'distance'] }) }),
    ]) {
      const data = check(doc, withKernel(batch.kernel));
      expect(summary(data)).toEqual(expected);
      expect(data.narrowPhase.batched).toBe(0);
      expect(batch.distances()).toBeGreaterThan(0);
    }
    const unused = batching(sameClasses, { info: () => ({ capabilities: ['analyze', 'distance'] }) });
    check(doc, withKernel(unused.kernel));
    expect(unused.requests).toHaveLength(0);
  });

  it('a batch stopped by the deadline leaves its pairs not_run: no per-pair retry, nothing cached', () => {
    const cache = createPairCache();
    const stopped = batching(() => null, { lastRefusal: () => 'KRN_TIMEOUT: stage=check_pairs fraction=0.5' });
    const data = check(row(), withKernel(stopped.kernel, { pairCache: cache }));
    expect(stopped.distances()).toBe(0);
    expect(data.items.map((item) => item.code)).toContain('FPR_KERNEL_UNSUPPORTED');
    expect(data.items.map((item) => item.code)).not.toContain('FPR_PAIR_HARD');
    const again = batching(sameClasses);
    expect(check(row(), withKernel(again.kernel, { pairCache: cache })).items.map((item) => item.code)).toContain('FPR_PAIR_HARD');
    expect(again.requests).toHaveLength(1);
  });

  it('a pair the kernel cannot tell (null) is reported not_run, a clear pair is silent', () => {
    const batch = batching((request) => request.pairs.map((_, at) => (at === 0 ? null : { kind: 'clear' })));
    const data = check(row(), withKernel(batch.kernel));
    expect(data.items.map((item) => item.code).filter((code) => code.startsWith('FPR_PAIR') || code === 'FPR_KERNEL_UNSUPPORTED')).toEqual([
      'FPR_KERNEL_UNSUPPORTED',
    ]);
    expect(data.narrowPhase.classified).toBe(0);
  });

  it('keeps pairs it already knows out of the next batch (persistent pair cache)', () => {
    const cache = createPairCache();
    const first = batching(sameClasses);
    const doc = row();
    check(doc, withKernel(first.kernel, { pairCache: cache }));
    const second = batching(sameClasses);
    const data = check(doc, withKernel(second.kernel, { pairCache: cache }));
    expect(second.requests).toHaveLength(0);
    expect(data.symmetry.cacheHits).toBeGreaterThan(0);
    expect(data.items.map((item) => item.code)).toContain('FPR_PAIR_HARD');
  });

  it('sends one pair per symmetry class of an instance ring, not one per concrete pair', () => {
    let doc = createEmptyDocument();
    const seeded = execute(doc, 'add_box', { size: [10, 10, 10], position: [20, 0, 0] }, withKernel(kernel));
    doc = seeded.document;
    const ring = execute(doc, 'array_polar', { id: seeded.affected[0], count: 12, center: [0, 0, 0], as: 'instances' }, withKernel(kernel));
    expect(ring.rejected, ring.summary).toBeUndefined();
    const batch = batching(sameClasses);
    const data = check(ring.document, withKernel(batch.kernel));
    expect(batch.requests).toHaveLength(1);
    expect(batch.requests[0]?.pairs.length).toBe(data.symmetry.pairsEvaluated);
    expect(data.symmetry.pairsEvaluated).toBeLessThan(data.narrowPhase.candidates);
  });
});

describe('a batch larger than one deadline (chunked requests)', () => {
  const tolerances = { epsTouch: 1e-6, clearance: 0, containmentRatio: 0.95, volumeRelative: 1e-6, mmPerUnit: 1 };
  const parts = Array.from({ length: 5001 }, (_, k): AssemblyPart => {
    const recipe = { op: 'solid', entity: { id: `p${k}`, kind: 'box', size: [1, 1, 1], position: [k, 0, 0] } } as unknown as ShapeRecipe;
    return { id: `p${k}`, recipe, shape: { key: `p${k}`, recipe } as never, mesh: null, min: [0, 0, 0], max: [1, 1, 1] };
  });
  const items = parts.slice(1).map((b, k) => ({ a: parts[k] as AssemblyPart, b, volumeA: 1, volumeB: 1 }));
  const touching = (request: PairCheckRequest): PairCheckResult[] =>
    request.pairs.map(() => ({ kind: 'touch', distance: 0, volume: 0, penetration: 0, pointA: [0, 0, 0], pointB: [0, 0, 0] }));
  const evaluator = (k: GeometryKernel): ReturnType<typeof createPairEvaluator> =>
    createPairEvaluator({ kernel: k, tolerances, symmetry: false, cache: null, salt: 'test' });

  it('sends chunks of at most 2000 pairs and classifies every pair', () => {
    const batch = batching((request) => touching(request));
    const pairs = evaluator(batch.kernel);
    pairs.prepare(items);
    expect(batch.requests.map((request) => request.pairs.length)).toEqual([2000, 2000, 1000]);
    expect(items.every(({ a, b }) => pairs.evaluate(a, b, 1, 1)?.kind === 'touch')).toBe(true);
    expect(pairs.stats.batched).toBe(items.length);
  });

  it('keeps what finished when a chunk answers pending: the pending pairs and later chunks are not run, nothing is cached', () => {
    let calls = 0;
    const batch = batching((request) => {
      calls++;
      return calls === 1
        ? touching(request)
        : (request.pairs.map((_, at) => (at < 10 ? touching(request)[0] : { kind: 'pending' })) as PairCheckResult[]);
    });
    const pairs = evaluator(batch.kernel);
    pairs.prepare(items);
    expect(batch.requests).toHaveLength(2);
    const answers = items.map(({ a, b }) => pairs.evaluate(a, b, 1, 1));
    expect(answers.slice(0, 2010).every((pair) => pair?.kind === 'touch')).toBe(true);
    expect(answers.slice(2010).every((pair) => pair === null)).toBe(true);
    expect(batch.distances()).toBe(0);
  });
});
