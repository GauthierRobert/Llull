/** Plan SC-S3P-08 (VC-S3P-28, VC-S3P-29): severities, decisions that survive a re-run, a moved object resolves its record. */
import { describe, expect, it } from 'vitest';
import { type PlanReport, expectRow, loadScenarioPlan, runScenarioPlan } from './planHarness';

const plan = loadScenarioPlan('sc-s3p-08-interference-records.json');
const report: PlanReport = runScenarioPlan(plan);

describe('SC-S3P-08 interference records', () => {
  it('runs every step as the plan states', () => {
    expect(report.steps.map((step) => [step.command, step.ok])).toEqual([
      ['add_equipment', true],
      ['add_steel_member', true],
      ['add_steel_member', true],
      ['add_cable_tray', true],
      ['set_interference_aspects', true],
      ['run_interference_check', true],
      ['set_interference_status', false],
      ['set_interference_status', true],
      ['run_interference_check', true],
      ['move_building_element', true],
      ['run_interference_check', true],
    ]);
  });

  it.each(plan.expected.map((row, index) => [index, row] as const))('expected row %i', (_index, row) => {
    expectRow(report, row);
  });

  it('keeps one record per pair: severe through member, clearance near member, optional tray', () => {
    const records = (report.steps[5]?.data as { records: Array<{ severity: string; pair: string[]; aspects: string[] }> }).records;
    expect(records.map((record) => record.severity)).toEqual(['severe', 'clearance', 'optional']);
    expect(new Set(records.map((record) => record.pair.join('|'))).size).toBe(3);
    expect(records[0]?.aspects).toEqual(['physical', 'physical']);
    expect(records[2]?.aspects).toEqual(['physical', 'maintenance']);
  });

  it('resolves exactly the tray record after the move and keeps the accepted decision', () => {
    const records = (report.steps[10]?.data as { records: Array<{ severity: string; state: string; action: string; reason?: string }> })
      .records;
    expect(records.filter((record) => record.state === 'resolved').map((record) => record.severity)).toEqual(['optional']);
    const severe = records.find((record) => record.severity === 'severe');
    expect(severe).toMatchObject({ state: 'kept', action: 'none', reason: 'pump base bolted to the member by design' });
  });
});
