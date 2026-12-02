/**
 * Gap 12 S3P-M4, SC-S3P-01: supply main from AHU-101:SA1 with a volume damper and three diffusers, sized by equal friction at 1.0 Pa/m, then pressure drop,
 * check, takeoff and IFC through `build_project`; VC-S3P-03 / 05 rows are asserted from the plan and the index-path relation explicitly.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-01-hvac-supply.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-01 HVAC supply', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-03, 05)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
  });

  it('relation: the index path is the largest total, the leg-1 take-off; every path is complete', () => {
    const row = plan.expected.find((candidate) => candidate.relation !== undefined);
    expect(row?.step).toBe(9);
    const paths = actualOf(report, { step: 9, path: 'data.paths' }) as Array<{
      terminalId: string;
      totalPa: number;
      complete: boolean;
      balancingPa: number;
    }>;
    expect(paths.every((path) => path.complete)).toBe(true);
    const largest = paths.reduce((best, path) => (path.totalPa > best.totalPa ? path : best));
    expect(actualOf(report, { step: 9, path: 'data.criticalPath.terminal' })).toBe(largest.terminalId);
    expect(largest.terminalId).toBe(actualOf(report, { step: 6, path: 'data.terminalId' }));
    expect(actualOf(report, { step: 6, path: 'data.atMm' })).toBeCloseTo(6000, 9);
    for (const path of paths) expect(path.balancingPa).toBeCloseTo(largest.totalPa - path.totalPa, 9);
  });
});
