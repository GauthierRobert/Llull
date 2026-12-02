/**
 * Gap 12 S3P-M5, SC-S3P-03: rod hangers on the pump-to-drum line under three IPE300 beams through `build_project`; VC-S3P-10 / 11 / 13 / 14 rows are asserted
 * from the plan and the one-sheet-per-support relation explicitly.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-03-support-assemblies.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-03 support assemblies', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-10, 11, 13, 14)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
  });

  it('relation: one sheet per placed support (3 supports, 3 BOM rows of 3 components, 9 components)', () => {
    const row = plan.expected.find((candidate) => candidate.relation !== undefined);
    expect(row?.step).toBe(17);
    const supports = actualOf(report, { step: 13, path: 'data.supports' }) as Array<{ id: string }>;
    const sheets = actualOf(report, { step: 17, path: 'data.sheets' }) as Array<{ supportId: string; content: string }>;
    expect(supports).toHaveLength(3);
    expect(sheets.map((sheet) => sheet.supportId)).toEqual(supports.map((support) => support.id));
    expect(sheets.every((sheet) => sheet.content.startsWith('<svg') && sheet.content.includes('ROD L = 652.85'))).toBe(true);
    const bom = actualOf(report, { step: 16, path: 'data.rows' }) as Array<{ components: number }>;
    expect(bom.map((entry) => entry.components)).toEqual([3, 3, 3]);
    expect(actualOf(report, { step: 15, path: 'data.supports[0].utilisation' })).toBeCloseTo(952.17 / 3300, 4);
  });
});
