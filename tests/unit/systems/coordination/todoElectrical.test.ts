/** The raceway findings reach the To Do List (FR-S3P-27): plan SC-S3P-02's overfilled tray and tight bend are rows of `todo_list`. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { loadScenarioPlan } from '../../plant/parity/planHarness';

interface Counts {
  byCode: Record<string, number>;
}

describe('electrical To Do provider', () => {
  it('lists every check_electrical finding with its code and objects', () => {
    const plan = loadScenarioPlan('sc-s3p-02-raceway-cables.json');
    const doc = execute(createEmptyDocument(), 'build_project', { actions: plan.actions, onError: 'continue' }).document;
    const check = execute(doc, 'check_electrical', {}).data as { findings: Array<{ code: string; ids: string[] }>; counts: Counts };
    const todo = execute(doc, 'todo_list', { disciplines: ['electrical'] }).data as {
      total: number;
      rows: Array<{ provider: string; code: string; objectIds: string[] }>;
      counts: Counts;
    };
    expect(check.findings.length).toBeGreaterThan(0);
    expect(todo.total).toBe(check.findings.length);
    expect(todo.counts.byCode).toEqual(check.counts.byCode);
    expect(todo.rows.every((row) => row.provider === 'check_electrical' && row.objectIds.length > 0)).toBe(true);
    expect(todo.counts.byCode['ELC_TRAY_FILL']).toBeGreaterThanOrEqual(1);
  });

  it('stays silent in a document without electrical data', () => {
    expect((execute(createEmptyDocument(), 'todo_list', { disciplines: ['electrical'] }).data as { total: number }).total).toBe(0);
  });
});
