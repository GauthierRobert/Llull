/** S3P-M8 gap closure: foundation findings in check_equipment and the To Do List, equipment rows in check_foundations. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { foundedPumpDoc, pumpDoc, step, at } from './s3pFixtures';

type Row = { check: string; utilisation: number; value: number; limit: number; column: string };

describe('foundation findings reach check_equipment and todo_list', () => {
  it('EQF_MASS_RATIO is a warning of check_equipment (legacy block equipment too) and an item of the To Do List', () => {
    const doc = foundedPumpDoc();
    const checked = execute(doc, 'check_equipment', {});
    const issues = (checked.data as { issues: Array<{ code: string; ids: string[]; paths: string[] }> }).issues;
    expect(issues.find((issue) => issue.code === 'EQF_MASS_RATIO')).toMatchObject({ ids: ['equipment-1'], paths: ['foundation'] });
    const todo = execute(doc, 'todo_list', {});
    expect(JSON.stringify(todo.data)).toContain('EQF_MASS_RATIO');
    const heavy = step(doc, 'add_equipment_foundation', { equipment: 'P-101', type: 'block', edgeMm: 150, heightMm: 700, rotating: true });
    expect(JSON.stringify(execute(heavy, 'check_equipment', {}).data)).not.toContain('EQF_');
  });

  it('EQF_BEARING and EQF_WEIGHT_UNKNOWN are reported; a degenerate foundation is EQF_DEGENERATE', () => {
    const bearing = step(pumpDoc(), 'add_equipment_foundation', {
      equipment: 'P-101',
      type: 'block',
      edgeMm: 150,
      heightMm: 700,
      soilBearingKpa: 1,
    });
    expect(JSON.stringify(execute(bearing, 'check_equipment', {}).data)).toContain('EQF_BEARING');
    const unweighed = step(createDoc(), 'add_equipment_foundation', {
      equipment: 'X-1',
      type: 'block',
      edgeMm: 100,
      heightMm: 300,
      rotating: true,
    });
    expect(JSON.stringify(execute(unweighed, 'check_equipment', {}).data)).toContain('EQF_WEIGHT_UNKNOWN');
  });
});

function createDoc(): ReturnType<typeof pumpDoc> {
  return step(pumpDoc(), 'add_equipment', { name: 'Unweighed', mark: 'X-1', location: [5000, 0], size: [1000, 500, 600] });
}

describe('check_foundations reads equipment foundations', () => {
  it('without a portal frame: bearing and mass-ratio rows of the plan foundation (ratio 2.9908 < 3 fails)', () => {
    const result = execute(foundedPumpDoc(), 'check_foundations', {});
    expect(result.rejected).toBeUndefined();
    const rows = (result.data as { rows: Row[] }).rows;
    const bearing = rows.find((row) => row.check === 'equipment soil bearing') as Row;
    expect(bearing.column).toBe('P-101');
    expect(bearing.limit).toBe(150);
    expect(bearing.utilisation).toBeCloseTo(((650 + 1944) * 9.80665) / 1000 / 1.35 / 150, 3);
    const ratio = rows.find((row) => row.check === 'equipment mass ratio') as Row;
    expect(ratio.utilisation).toBeCloseTo(3 / 2.990769, 4);
    expect(at(result.data, 'failures')).toEqual(['efnd-equipment-1']);
  });

  it("a foundation's own soilBearingKpa is the limit; a document without frames or foundations still refuses", () => {
    const strict = step(pumpDoc(), 'add_equipment_foundation', {
      equipment: 'P-101',
      type: 'block',
      edgeMm: 150,
      heightMm: 700,
      soilBearingKpa: 1,
    });
    const rows = (execute(strict, 'check_foundations', {}).data as { rows: Row[] }).rows;
    expect(rows.find((row) => row.check === 'equipment soil bearing')?.limit).toBe(1);
    expect(rows.find((row) => row.check === 'equipment soil bearing')?.utilisation).toBeGreaterThan(1);
    expect(execute(pumpDoc(), 'check_foundations', {}).summary).toContain('check_foundations failed');
  });
});

describe('check_foundations with an unresolvable frame level', () => {
  it('answers the equipment rows alone when the portal frame level cannot be resolved', () => {
    const result = execute(foundedPumpDoc(), 'check_foundations', { levelId: 'no-such-level' });
    expect(result.rejected).toBeUndefined();
    expect(result.summary).toContain('no portal frame on the level');
    const rows = (result.data as { rows: Row[] }).rows;
    expect(rows.map((row) => row.check)).toEqual(['equipment soil bearing', 'equipment mass ratio']);
    expect(execute(pumpDoc(), 'check_foundations', { levelId: 'no-such-level' }).summary).toContain('check_foundations failed');
  });
});
