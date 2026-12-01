/**
 * Plant 12 S3P-M1, plan SC-S3P-07 (VC-S3P-24, VC-S3P-25): approve V-101 without the reviewer role, approve it as reviewer, try to move it (locked, document
 * unchanged), return it to working and move it (the run follows); the To Do List rows equal the findings of the checks it aggregates.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport } from './planHarness';

const plan = loadScenarioPlan('sc-s3p-07-status-todo.json');
const report: PlanReport = runScenarioPlan(plan);

describe('SC-S3P-07 status and To Do List (VC-S3P-24, VC-S3P-25)', () => {
  it('runs every step except the two refusals the plan expects', () => {
    expect(report.steps).toHaveLength(plan.actions.length);
    expect(report.steps.flatMap((step, index) => (step.ok ? [] : [index]))).toEqual([8, 10]);
  });

  it.each(plan.expected.filter((row) => row.relation === undefined).map((row) => [`step ${row.step} ${row.path}`, row] as const))(
    '%s',
    (_label, row) => {
      expectRow(report, row);
    },
  );

  it('refuses the approval of a designer and the edit of an approved object, with the document unchanged (VC-S3P-24)', () => {
    expect(report.steps[8]?.error?.code).toBe('S3P_STATUS_ROLE');
    expect(report.steps[9]?.ok).toBe(true);
    expect(report.steps[10]?.error?.code).toBe('S3P_OBJECT_LOCKED');
    expect(report.steps[10]?.summary).toContain('V-101');
    expect(report.steps[11]?.ok).toBe(true);
    expect(report.steps[12]?.ok).toBe(true);
  });

  it('the locked edit leaves the document as it was (hash equal before and after the refused step)', () => {
    const upTo = (count: number): CadDocument =>
      execute(createEmptyDocument(), 'build_project', { actions: plan.actions.slice(0, count), onError: 'continue' }).document;
    const hash = (doc: CadDocument): unknown => execute(doc, 'document_content_hash', {}).data;
    expect(hash(upTo(11))).toEqual(hash(upTo(10)));
  });

  it('relation: todo_list total = check_piping issues + check_equipment findings + check_plant_data findings (+ other providers, 0 here), step 16', () => {
    const issues = (report.steps[13]?.data as { issues: unknown[] }).issues.length;
    const equipment = (report.steps[14]?.data as { issues: unknown[] }).issues.length;
    const data = (report.steps[15]?.data as { findings: unknown[] }).findings.length;
    const todo = report.steps[16]?.data as {
      total: number;
      rows: Array<{ provider: string }>;
      counts: { byProvider: Record<string, number> };
    };
    expect(todo.total).toBe(issues + equipment + data);
    expect(todo.total).toBeGreaterThan(0);
    expect(todo.counts.byProvider).toEqual({ check_piping: issues, check_plant_data: data });
  });
});
