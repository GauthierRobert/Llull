/**
 * Gap 12 S3P-M9, SC-S3P-05: IPE300 beam with a 50 mm box encasement and an IPE300 column with 25 mm contour fireproofing up to EL 9000 (VC-S3P-17), a slab crossed by the
 * +Z leg of the pump line (VC-S3P-18, 19): one unopened crossing, then a sleeve of 164.3 mm, then none. Corrections of the draft plan (reported): steps 15 / 16 use
 * request_provision (find_penetrations is read-only) and the generic finding code SVC_UNOPENED_CROSSING.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-05-structure-fireproofing-penetrations.json');
  report = runScenarioPlan(plan);
});

describe('SC-S3P-05 fireproofing and penetrations', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (VC-S3P-17, 18, 19)', () => {
    for (const row of plan.expected) expectRow(report, row);
  });

  it('the beam box is 0.5677 m3 and the column is protected over 9000 mm only', () => {
    expect(actualOf(report, { step: 12, path: 'data.members[0].volumeM3' })).toBeCloseTo(0.567745, 5);
    expect(actualOf(report, { step: 12, path: 'data.members[1].lengthMm' })).toBe(12000);
    expect(actualOf(report, { step: 12, path: 'data.members[1].fireproofedLengthMm' })).toBe(9000);
  });

  it('the single crossing is the pump line through the slab, and the sleeve makes it provided', () => {
    expect(actualOf(report, { step: 14, path: 'data.crossings[*].hostKind' })).toEqual(['slab']);
    expect(actualOf(report, { step: 14, path: 'data.crossings[0].status' })).toBe('unopened');
    expect(actualOf(report, { step: 16, path: 'data.crossings[0].status' })).toBe('provided');
  });
});
