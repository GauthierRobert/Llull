/** The interference records reach the To Do List (FR-S3P-27): open records are rows, accepted and resolved ones are not. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { scene, withAspects } from './fixtures';
import type { InterferenceRecord } from '@aec/systems/interference/model';

interface TodoData {
  total: number;
  rows: Array<{ provider: string; code: string; state: string; objectIds: string[]; fixCommand?: string }>;
  counts: { byProvider: Record<string, number> };
}

const todo = (doc: Parameters<typeof execute>[0]): TodoData =>
  execute(doc, 'todo_list', { disciplines: ['interference'] }).data as TodoData;

describe('interference To Do provider', () => {
  it('lists every open record with its severity code and fix command, then drops accepted and resolved ones', () => {
    const checked = apply(withAspects(scene().doc), 'run_interference_check', {});
    const records = Object.values(checked.systems?.interference?.records ?? {}) as InterferenceRecord[];
    const rows = todo(checked).rows;
    expect(rows.map((row) => row.code).sort()).toEqual(['ICK_CLEARANCE', 'ICK_OPTIONAL', 'ICK_SEVERE']);
    expect(rows.every((row) => row.provider === 'run_interference_check' && row.fixCommand === 'set_interference_status')).toBe(true);
    expect(rows.find((row) => row.code === 'ICK_OPTIONAL')?.state).toBe('warning');
    const severe = records.find((record) => record.severity === 'severe') as InterferenceRecord;
    const accepted = apply(checked, 'set_interference_status', { recordId: severe.id, action: 'none', reason: 'by design' });
    expect(
      todo(accepted)
        .rows.map((row) => row.code)
        .sort(),
    ).toEqual(['ICK_CLEARANCE', 'ICK_OPTIONAL']);
  });

  it('gives no row without an interference slice', () => {
    expect(todo(createEmptyDocument()).total).toBe(0);
  });
});
