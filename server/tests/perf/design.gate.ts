/** PERF1 gate, `.lld` evaluation (TECHNICAL_SPEC 08-assembly-scale §8; budgets.ts `design.*`). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { expectWithinBudget, medianMs, reportMeasurements } from './harness';

beforeAll(async () => {
  setGeometryKernel(await createManifoldKernel());
});
afterAll(() => {
  setGeometryKernel(null);
  console.warn(reportMeasurements());
});

const apply = (source: string): ReturnType<typeof execute> => execute(createEmptyDocument(), 'apply_design', { source });

describe('design language performance budgets (ASC M4b)', () => {
  it('design.eval.list100k: a 100,000-item list built with a comprehension and each, summed', async () => {
    const source = 'fn total(n) = sum([for i in 0..<n: each [i, 1]])\nadd_box a size=[1, 1, total(50000)]\n';
    let result = apply(source);
    const elapsed = await medianMs(() => {
      result = apply(source);
    }, 5);
    expect(result.error, result.summary).toBeUndefined();
    expect(Object.values(result.document.entities)[0]?.kind).toBe('box');
    expectWithinBudget('design.eval.list100k', elapsed);
  });

  it('design.eval.budget_refusal: a hostile design is refused by the run budget, not run to the end', async () => {
    const source = 'fn big() = len([for i in 0..<100000: i])\nfor i in 0..99 {\n  add_box b{i} size=[1, 1, big()]\n}\n';
    let result = apply(source);
    const elapsed = await medianMs(() => {
      result = apply(source);
    }, 3);
    expect(result.error?.code).toBe('DESIGN_EVAL_LIMIT');
    expectWithinBudget('design.eval.budget_refusal', elapsed);
  });
});
