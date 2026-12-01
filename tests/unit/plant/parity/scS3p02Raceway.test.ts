/**
 * Gap 12 S3P-M3, SC-S3P-02: the raceway scenario (ladder tray from above MCC-1 to above PM-101, one 30 mm power cable, then 60 x 20 mm cables) runs
 * through `build_project`; VC-S3P-07 / 08 / 09 rows are asserted from the plan and the `relation` row explicitly.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-02-raceway-cables.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-02 raceway and cables', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-07, 08, 09)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
  });

  it('relation: 60 x pi/4 x 20^2 / (300 x 100) = 0.6283 plus C-101 pushes the tray over the 0.40 limit (ELC_TRAY_FILL on both legs)', () => {
    const row = plan.expected.find((candidate) => candidate.relation !== undefined);
    expect(row?.step).toBe(10);
    const counts = actualOf(report, { step: 10, path: 'data.counts.byCode' }) as Record<string, number>;
    expect(counts['ELC_TRAY_FILL']).toBeGreaterThanOrEqual(1);
    const findings = actualOf(report, { step: 10, path: 'data.findings' }) as Array<{ code: string; detail: { fill: number } }>;
    const fill = findings.find((finding) => finding.code === 'ELC_TRAY_FILL')?.detail.fill as number;
    expect(fill).toBeCloseTo((60 * Math.PI * 400 + Math.PI * 900) / 4 / 30000, 6);
  });

  it('ends at the documented routed length and schedule length', () => {
    expect(actualOf(report, { step: 5, path: 'data.cables[tag=C-101].routedLengthMm' })).toBeCloseTo(41500, 6);
    expect(actualOf(report, { step: 6, path: 'data.rows[tag=C-101].scheduleLengthM' })).toBeCloseTo(44.5, 9);
  });
});
