/** PERF1 gate, assembly scale: a whole-document bounds query on kernel-backed parts through the real sidecar (budgets.ts `document.query.*`). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import type { IsolatedKernel } from '../../src/kernel/isolatedKernel';
import { createNativeTestKernel, describeNativeWhen } from '../kernelTestSupport';
import { expectWithinBudget, reportMeasurements } from './harness';

const PARTS = 2450;

describeNativeWhen({ capabilities: ['shapeBounds'], label: 'assembly.gate' })('assembly performance budgets (PERF1)', () => {
  let kernel: IsolatedKernel;
  beforeAll(() => {
    kernel = createNativeTestKernel();
  }, 120_000);
  afterAll(() => {
    kernel.dispose();
    console.warn(reportMeasurements());
  });

  it('document.query.find_entities_bbox2450: nearPoint reads the exact box of every part (cold run logged, repeated run budgeted)', () => {
    const base = execute(createEmptyDocument(), 'extrude_profile', {
      profile: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      depth: 5,
    });
    const prototype = base.document.entities[base.affected[0] as string]!;
    const entities: CadDocument['entities'] = {};
    const order: string[] = [];
    for (let i = 0; i < PARTS; i++) {
      const id = `part-${String(i).padStart(5, '0')}`;
      entities[id] = { ...prototype, id, position: [(i % 50) * 20, Math.floor(i / 50) * 20, 0], depth: 5 + i * 0.001 } as typeof prototype;
      order.push(id);
    }
    const doc: CadDocument = { ...createEmptyDocument(), entities, order };
    const ctx = { ...defaultContext(), kernel };
    const query = { nearPoint: { point: [500, 500, 0] as Vec3, radius: 5000 } };
    const timed = (): number => {
      const started = performance.now();
      const result = execute(doc, 'find_entities', query, ctx);
      expect((result.data as { count: number }).count).toBe(PARTS);
      return performance.now() - started;
    };
    const cold = timed();
    const runs = [timed(), timed(), timed()].sort((a, b) => a - b);
    console.warn(
      `find_entities nearPoint over ${PARTS} kernel-backed parts: cold ${cold.toFixed(0)} ms, repeated ${runs.map((ms) => ms.toFixed(0)).join('/')} ms`,
    );
    expectWithinBudget('document.query.find_entities_bbox2450', runs[1] ?? Infinity);
  });
});
