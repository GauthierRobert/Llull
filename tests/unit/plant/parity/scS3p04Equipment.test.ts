/**
 * Gap 12 S3P-M8, SC-S3P-04: block foundation under P-101 (1500 x 900 x 600, 0.81 m3, mass ratio 2.9908, EQF_MASS_RATIO, anchors at +-525 / +-225), an air cooler E-201 and
 * a compressor K-301 with HVAC, cableway and foundation ports; VC-S3P-15 / 16 rows are asserted from the plan.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-04-equipment-foundation.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-04 equipment foundation and templates', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-15)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
  });

  it('VC-S3P-16: 9 port rows, 4 air cooler nozzles, 2 compressor nozzles and the four disciplines', () => {
    const ports = actualOf(report, { step: 7, path: 'data.ports' }) as Record<string, { discipline: string; tag: string }>;
    const rows = Object.values(ports);
    expect(rows).toHaveLength(9);
    expect(rows.filter((row) => row.tag === 'E-201' && row.discipline === 'piping')).toHaveLength(4);
    expect(rows.filter((row) => row.tag === 'K-301' && row.discipline === 'piping')).toHaveLength(2);
    expect([...new Set(rows.map((row) => row.discipline))].sort()).toEqual(['cableway', 'foundation', 'hvac', 'piping']);
    expect(Object.keys(ports)).toContain('K-301:F1');
  });
});
