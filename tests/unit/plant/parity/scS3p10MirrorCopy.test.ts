/** Gap 12 S3P-M10, SC-S3P-10: P-101 mirrored across x = 10000 as P-102 (nozzle ports reflected), copied by +5000 Y as P-103; VC-S3P-21 rows asserted from the plan. */
import { beforeAll, describe, expect, it } from 'vitest';
import { expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-10-mirror-copy.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-10 mirror and copy', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-21)', () => {
    for (const row of plan.expected) expectRow(report, row);
  });
});
