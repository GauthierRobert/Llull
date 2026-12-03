/**
 * Gap 12 S3P-M12, SC-S3P-12 (VC-S3P-42): the SC-RTE-01 unit plus a 600 x 300 supply duct and a 300 ladder tray crossing the +Y leg of the pipe; one clash run sees pipe, duct and tray, IFC carries every kind, the
 * line list has the routed line and the nozzle schedule names it (findings F-01 / F-02 fixed), the To Do List shows the clashes. Plan corrections (reported): the duct and the tray started at EL 5500 / 5000, 3 m above
 * a pipe whose highest point is EL 4000 at the vessel, so nothing clashed: both now run at EL 2500 across the +Y leg (the duct at y = 1000, the tray at y = 2000); the To Do List reads interference records, so the plan
 * runs `run_interference_check` before it; the inline specs are the specs of SC-S3P-01 / 02. The kinds of every S3P milestone reach the same surfaces in tests/unit/contract/plantKindSurfaces.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-12-unit-all-disciplines.json');
  report = runScenarioPlan(plan);
});

const stepOf = (command: string, nth = 0): number =>
  plan.actions.map((action, index) => (action.command === command ? index : -1)).filter((index) => index >= 0)[nth] as number;

describe('SC-S3P-12 unit, all disciplines', () => {
  it('every step of the plan succeeds', () => {
    const failed = report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);
    expect(failed).toEqual([]);
  });

  it('asserts every value row of the plan (F-01 line list, F-02 nozzle schedule)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
  });

  it('relation: one clash run sees the duct / pipe and the tray / pipe hits, both hard', () => {
    const row = plan.expected.find((candidate) => candidate.step === stepOf('check_clashes'));
    expect(row?.relation).toContain('duct / pipe');
    const clashes = actualOf(report, { step: stepOf('check_clashes'), path: 'data.clashes' }) as Array<{
      a: string;
      b: string;
      kind: string;
    }>;
    expect(clashes.map((clash) => `${clash.a} x ${clash.b}`).sort()).toEqual([
      'crun-12.1/seg-0 x run-8.1/pipe-2',
      'duct-10.1/seg-0 x run-8.1/pipe-2',
    ]);
    expect(clashes.every((clash) => clash.kind === 'hard')).toBe(true);
  });

  it('IFC carries pipe parts, the duct segment and the cable carrier', () => {
    const summary = report.steps[stepOf('export_ifc')]?.summary ?? '';
    expect(summary).toMatch(/Pipe runs: 13 product/);
    expect(summary).toMatch(/Electrical: 1 carrier segment/);
    expect(summary).toMatch(/HVAC: 1 duct segment/);
  });

  it('the To Do List shows the duct / pipe and tray / pipe clashes as interference records on those objects', () => {
    const rows = actualOf(report, { step: stepOf('todo_list'), path: 'data.rows' }) as Array<{ code: string; objectIds: string[] }>;
    const severe = rows.filter((row) => row.code === 'ICK_SEVERE');
    expect(severe).toHaveLength(2);
    expect(severe.map((row) => row.objectIds)).toEqual([
      ['crun-12.1', 'run-8.1'],
      ['duct-10.1', 'run-8.1'],
    ]);
  });
});
