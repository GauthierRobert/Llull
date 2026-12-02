/**
 * Gap 12 S3P-M6, SC-S3P-06: four equipment and an area (centroid / overlap / inside membership), a keep-out and an escape space, and a maintenance space attached
 * to P-201 that follows its 2000 mm move; VC-S3P-20 rows are asserted from the plan. The last plan row lists the centre of the attached box at z = 0 (its base): the true
 * centre of a box 1200 high is z = 600 (corrected here, plan correction reported).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-06-spaces.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-06 spaces', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-20), the centre row with the true centre z = 600', () => {
    for (const row of plan.expected.filter((candidate) => candidate.path !== 'data.space.centre')) expectRow(report, row);
    expectRow(report, { step: 13, path: 'data.space.centre', value: [5500, 2000, 600] });
  });

  it('the attached space followed the 2000 mm move of P-201 and now meets the drum', () => {
    expect(actualOf(report, { step: 13, path: 'data.space.min' })).toEqual([5000, 1500, 0]);
    expect(actualOf(report, { step: 13, path: 'data.space.max' })).toEqual([6000, 2500, 1200]);
    expect(actualOf(report, { step: 13, path: 'data.objects[*].tag' })).toEqual(['V-201']);
  });
});
