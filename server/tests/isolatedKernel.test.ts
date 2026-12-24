/**
 * The native OCC kernel runs behind a worker thread proxy: a forced abort or a hang kills only the worker (and with it the sidecar), the
 * call returns null, and the next call respawns it; the real binary serves the ops, fixture workers script the protocol corner cases.
 */

import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Entity } from '@core/model/types';
import { createIsolatedKernel, type IsolatedKernel } from '../src/kernel/isolatedKernel';
import { createNativeKernel } from '../src/kernel/nativeKernel';
import { handleOf } from '@core/geometry/shapeKernel';
import { booleanMesh, leaf, meshOf, nativeKernelBinary } from './kernelTestSupport';
import { requireTool } from '../../tests/requireTool';

const box = (size: number): Entity =>
  ({
    id: 'b',
    kind: 'box',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    size: [size, size, size],
    layerId: 'layer-default',
    color: '#888888',
  }) as Entity;

const kernels: IsolatedKernel[] = [];
const make = (callTimeoutMs?: number): IsolatedKernel => {
  const kernel = createNativeKernel(nativeKernelBinary!, { testHooks: true, ...(callTimeoutMs !== undefined ? { callTimeoutMs } : {}) });
  kernels.push(kernel);
  return kernel;
};

afterAll(() => kernels.forEach((kernel) => kernel.dispose()));

describe.skipIf(requireTool('native:llull-kernel', nativeKernelBinary !== null))('isolated native kernel (real binary)', () => {
  it('tessellates and runs booleans through the worker', () => {
    const kernel = make();
    expect(meshOf(kernel, box(2))?.indices).toHaveLength(36);
    const union = booleanMesh(kernel, 'union', box(2), { ...box(2), position: [1, 0, 0] } as Entity);
    expect(union).not.toBeNull();
    expect(kernel.crashCount()).toBe(0);
  }, 120_000);

  it('keeps a shape handle valid across a worker restart (rebuilt from its recipe)', () => {
    const kernel = make();
    const handle = kernel.evaluate({ op: 'fillet', source: leaf(box(4)), edges: [0], size: 0.5 });
    expect(handle).not.toBeNull();
    const before = kernel.tessellate(handle!);
    kernel.forceFailure('__abort');
    expect(kernel.crashCount()).toBe(1);
    expect(kernel.tessellate(handle!)?.positions).toEqual(before?.positions);
    expect(kernel.topology(handle!)?.faces).toHaveLength(7);
  }, 180_000);

  it('writes an assembly STEP through the worker: one shared part, one occurrence per use, also after a restart', () => {
    const kernel = make();
    const shape = kernel.evaluate(leaf(box(2)));
    expect(shape).not.toBeNull();
    const part = { shapes: [shape!] };
    const uses = [0, 10, 20].map((x) => ({
      part,
      position: [x, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
    }));
    const count = (text: string | null | undefined): number => text?.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)?.length ?? 0;
    expect(count(kernel.exportStepAssembly?.(uses))).toBe(3);
    kernel.forceFailure('__abort');
    expect(count(kernel.exportStepAssembly?.(uses))).toBe(3);
  }, 180_000);

  it('writes a nested assembly through the worker: the inner part is one product shared by every outer use', () => {
    const kernel = make();
    const shape = kernel.evaluate(leaf(box(2)));
    expect(shape).not.toBeNull();
    const identity = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] };
    const inner = { shapes: [shape!] };
    const outer = {
      shapes: [],
      children: [
        { part: inner, ...identity },
        { part: inner, ...identity, position: [5, 0, 0] as [number, number, number] },
      ],
    };
    const text = kernel.exportStepAssembly?.([
      { part: outer, ...identity },
      { part: outer, ...identity, position: [0, 9, 0] as [number, number, number] },
    ]);
    expect(text?.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)).toHaveLength(4);
    expect(text?.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(1);
  }, 180_000);

  it('survives a forced abort: null result, process alive, worker respawned', () => {
    const kernel = make();
    expect(meshOf(kernel, box(2))).not.toBeNull();
    kernel.forceFailure('__abort');
    expect(kernel.crashCount()).toBe(1);
    expect(meshOf(kernel, box(3))?.indices).toHaveLength(36);
    kernel.forceFailure('__abort');
    expect(kernel.crashCount()).toBe(2);
    expect(meshOf(kernel, box(4))).not.toBeNull();
  }, 180_000);

  it('kills a hung worker after the call timeout and recovers', () => {
    const kernel = make(1_500);
    expect(meshOf(kernel, box(2))).not.toBeNull();
    kernel.forceFailure('__hang');
    expect(kernel.crashCount()).toBe(1);
    expect(meshOf(kernel, box(2))).not.toBeNull();
  }, 180_000);

  it('reports a call killed for time as KRN_TIMEOUT naming the env var (lastRefusal)', () => {
    const kernel = make(1_500);
    expect(meshOf(kernel, box(2))).not.toBeNull();
    kernel.forceFailure('__hang');
    expect(kernel.lastRefusal?.()).toMatch(/^KRN_TIMEOUT: .*LLULL_OCC_TIMEOUT_MS/);
    expect(meshOf(kernel, box(2))).not.toBeNull();
  }, 180_000);

  it('keeps the worker for a graceful refusal such as an oversized fillet', () => {
    const kernel = make();
    expect(meshOf(kernel, box(10))).not.toBeNull();
    expect(kernel.evaluate({ op: 'fillet', source: leaf(box(10)), edges: [], size: 50 })).toBeNull();
    expect(kernel.crashCount()).toBe(0);
    expect(meshOf(kernel, box(2))).not.toBeNull();
  }, 120_000);

  describe('a worker that dies while idle', () => {
    const sleepSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

    it('is replaced on the next call (event loop blocked: status word flags the death)', () => {
      const kernel = make(20_000);
      expect(meshOf(kernel, box(2))).not.toBeNull();
      kernel.forceFailure('__exitIdle');
      sleepSync(1_500); // the worker exits; its 'exit' event cannot run on this blocked thread
      const started = Date.now();
      expect(meshOf(kernel, box(3))?.indices).toHaveLength(36);
      expect(Date.now() - started).toBeLessThan(15_000);
    }, 120_000);

    it('is replaced on the next call (exit event handled)', async () => {
      const kernel = make(20_000);
      expect(meshOf(kernel, box(2))).not.toBeNull();
      kernel.forceFailure('__exitIdle');
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const started = Date.now();
      expect(meshOf(kernel, box(3))?.indices).toHaveLength(36);
      expect(Date.now() - started).toBeLessThan(15_000);
    }, 120_000);
  });
});

describe('kernel worker proxy (fixture workers)', () => {
  it('a worker that exits with an unconsumed REPLY wakes the server as DIED, not at the timeout', () => {
    const kernel = createIsolatedKernel({
      entry: path.join(__dirname, 'fixtures', 'replyThenExitWorker.cjs'),
      execArgv: [],
      callTimeoutMs: 20_000,
    });
    kernels.push(kernel);
    const started = Date.now();
    expect(kernel.evaluate(leaf(box(2)))).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(kernel.crashCount()).toBe(1);
  }, 60_000);

  it('retries once when the background-loaded replacement worker dies on start', () => {
    const counterFile = path.join(os.tmpdir(), `llull-flaky-worker-${process.pid}`);
    rmSync(counterFile, { force: true });
    const kernel = createIsolatedKernel({ entry: path.join(__dirname, 'fixtures', 'flakyStartWorker.cjs'), execArgv: [], testHooks: true });
    kernels.push(kernel);
    try {
      expect(kernel.topology(handleOf(leaf(box(2))))).toEqual({ loads: 0 });
      kernel.forceFailure('__abort'); // the warm restart (load #1) dies on start
      expect(kernel.crashCount()).toBe(1);
      expect(kernel.topology(handleOf(leaf(box(2))))).toEqual({ loads: 2 });
    } finally {
      rmSync(counterFile, { force: true });
    }
  }, 60_000);

  it('returns null promptly instead of throwing when the worker cannot load', () => {
    const kernel = createIsolatedKernel({ entry: path.join(__dirname, 'missing-worker.js'), startTimeoutMs: 30_000 });
    const started = Date.now();
    expect(meshOf(kernel, box(2))).toBeNull();
    expect(Date.now() - started).toBeLessThan(15_000);
    kernel.dispose();
  }, 60_000);
});

describe('host memo of evaluate and shapeBounds (counting fixture worker)', () => {
  afterAll(() => rmSync(path.join(os.tmpdir(), `llull-counting-worker-${process.pid}`), { force: true }));
  const counting = (): IsolatedKernel => {
    const kernel = createIsolatedKernel({
      entry: path.join(__dirname, 'fixtures', 'countingWorker.cjs'),
      execArgv: [],
      testHooks: true,
      callTimeoutMs: 1_000,
      killGraceMs: 200,
    });
    kernels.push(kernel);
    return kernel;
  };
  type Counts = { evaluate: number; shapeBounds: number; tessellate: number };
  const countsOf = (kernel: IsolatedKernel): Counts => kernel.topology(handleOf(leaf(box(99)))) as unknown as Counts;
  const delta = (kernel: IsolatedKernel, run: () => void): Counts => {
    const before = countsOf(kernel);
    run();
    const after = countsOf(kernel);
    return {
      evaluate: after.evaluate - before.evaluate,
      shapeBounds: after.shapeBounds - before.shapeBounds,
      tessellate: after.tessellate - before.tessellate,
    };
  };

  it('a second evaluate and shapeBounds of the same recipe make no round trip, and a hit hands out a frozen box', () => {
    const kernel = counting();
    const first = delta(kernel, () => {
      const handle = kernel.evaluate(leaf(box(2)))!;
      expect(kernel.shapeBounds!(handle)).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
    });
    expect(first).toMatchObject({ evaluate: 1, shapeBounds: 1 });
    const second = delta(kernel, () => {
      const handle = kernel.evaluate(leaf(box(2)))!;
      const hit = kernel.shapeBounds!(handle)!;
      expect(Object.isFrozen(hit) && Object.isFrozen(hit.min) && Object.isFrozen(hit.max)).toBe(true);
    });
    expect(second).toMatchObject({ evaluate: 0, shapeBounds: 0 });
  }, 60_000);

  it('a refused evaluate is not memoised and is retried', () => {
    const kernel = counting();
    const calls = delta(kernel, () => {
      expect(kernel.evaluate(leaf(box(-1)))).toBeNull();
      expect(kernel.evaluate(leaf(box(-1)))).toBeNull();
    });
    expect(calls.evaluate).toBe(2);
  }, 60_000);

  it('the next call reaches the worker after an abort and after a hang-timeout recycle; a handle from before still tessellates', () => {
    const kernel = counting();
    const handle = kernel.evaluate(leaf(box(3)))!;
    expect(kernel.shapeBounds!(handle)).not.toBeNull();
    kernel.forceFailure('__abort');
    const afterAbort = delta(kernel, () => {
      const again = kernel.evaluate(leaf(box(3)))!;
      expect(kernel.shapeBounds!(again)).not.toBeNull();
    });
    expect(afterAbort).toMatchObject({ evaluate: 1, shapeBounds: 1 });
    kernel.forceFailure('__hang');
    expect(kernel.crashCount()).toBe(2);
    const afterHang = delta(kernel, () => {
      const again = kernel.evaluate(leaf(box(3)))!;
      expect(kernel.shapeBounds!(again)).not.toBeNull();
    });
    expect(afterHang).toMatchObject({ evaluate: 1, shapeBounds: 1 });
    // a handle taken before the restarts: the new worker never evaluated it, so the key-only call is answered 'not cached' and resent with the recipe
    const stale = kernel.evaluate(leaf(box(4)))!;
    kernel.forceFailure('__abort');
    expect(kernel.tessellate(stale)).toEqual({ positions: [0, 0, 0], indices: [] });
  }, 120_000);
});
