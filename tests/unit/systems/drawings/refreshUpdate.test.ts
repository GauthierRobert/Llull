/** `refresh_drawings`, `update_drawings` (FR-S3P-37, VC-S3P-31 / 32): out-of-date by content hash, revision clouds, unchanged drawings untouched, cross-cutting surfaces. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { create, drawingOf, styled } from './fixtures';

interface Refresh {
  checked: number;
  upToDate: number;
  outOfDate: Array<{ id: string; name: string; volume: string; changedObjects: string[] }>;
  sourceMissing: Array<{ id: string; reason: string }>;
  drawings: Array<{ id: string; state: string; revision: number }>;
}
interface Update {
  regenerated: Array<{ id: string; volume: string; revision: number; revisionClouds: number; changedObjects: string[]; svgSha256: string }>;
  skipped: Array<{ id: string; code: string }>;
  unchanged: number;
}

const refresh = (doc: CadDocument, params: Record<string, unknown> = {}): Refresh => data<Refresh>(doc, 'refresh_drawings', params);
const base = (): { doc: CadDocument; ids: string[] } => {
  const made = create(styled(), { volume: ['AREA-A', 'AREA-B'], viewStyle: 'equip' });
  return { doc: made.doc, ids: made.rows.map((row) => row.id) };
};
const move = (doc: CadDocument, elementId: string, delta: [number, number]): CadDocument =>
  apply(doc, 'move_building_element', { elementIds: [elementId], delta });

describe('refresh_drawings / update_drawings', () => {
  it('finds nothing out of date and regenerates nothing when the model did not change', () => {
    const { doc, ids } = base();
    expect(refresh(doc)).toMatchObject({ checked: 2, upToDate: 2, outOfDate: [], sourceMissing: [] });
    const result = execute(doc, 'update_drawings', {});
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.data).toMatchObject({ regenerated: [], unchanged: 2 });
    expect(refresh(doc, { drawingIds: [ids[0]] }).checked).toBe(1);
  });

  it('after a move in A only AREA-A is out of date; update bumps its revision with one cloud and leaves AREA-B byte-identical', () => {
    const { doc, ids } = base();
    const moved = move(doc, 'equipment-1', [0, 100]);
    const list = refresh(moved);
    expect(list.outOfDate.map((row) => [row.name, row.volume, row.changedObjects])).toEqual([['AREA-A plan', 'AREA-A', ['equipment-1']]]);
    expect(list.drawings.map((row) => row.state)).toEqual(['out_of_date', 'current']);
    const result = execute(moved, 'update_drawings', {});
    const updated = data<Update>(moved, 'update_drawings', {});
    expect(result.affected).toEqual([ids[0]]);
    expect(updated.regenerated).toMatchObject([
      { id: ids[0], volume: 'AREA-A', revision: 1, revisionClouds: 1, changedObjects: ['equipment-1'] },
    ]);
    expect(updated.unchanged).toBe(1);
    const [first, second] = [drawingOf(result.document, ids[0] as string), drawingOf(result.document, ids[1] as string)];
    expect(first).toMatchObject({ revision: 1 });
    expect(first.clouds).toHaveLength(1);
    expect(first.svgHash).toBe(updated.regenerated[0]?.svgSha256);
    expect(first.svgHash).not.toBe(drawingOf(doc, ids[0] as string).svgHash);
    expect(second).toBe(drawingOf(moved, ids[1] as string));
    expect(refresh(result.document).outOfDate).toEqual([]);
    const svg = data<{ files: Array<{ content: string }> }>(result.document, 'export_volume_drawing', { drawingId: ids[0] }).files[0]
      ?.content as string;
    expect(svg).toContain('stroke="#dd0000"');
    const dxf = data<{ files: Array<{ content: string }> }>(result.document, 'export_volume_drawing', {
      drawingId: ids[0],
      formats: ['dxf'],
    }).files[0]?.content as string;
    expect(dxf).toContain('DRW-REV');
  });

  it('merges overlapping clouds into one and keeps separate ones apart; the next update replaces the clouds', () => {
    const { doc, ids } = base();
    const both = move(move(doc, 'equipment-1', [0, 50]), 'equipment-2', [-1000, -500]);
    expect(data<Update>(both, 'update_drawings', {}).regenerated[0]).toMatchObject({
      revisionClouds: 1,
      changedObjects: ['equipment-1', 'equipment-2'],
    });
    const far = move(move(doc, 'equipment-1', [-400, 0]), 'equipment-2', [1000, 0]);
    expect(data<Update>(far, 'update_drawings', {}).regenerated[0]?.revisionClouds).toBe(2);
    const once = apply(move(doc, 'equipment-1', [0, 100]), 'update_drawings', {});
    const twice = apply(move(once, 'equipment-2', [0, 100]), 'update_drawings', {});
    expect(drawingOf(twice, ids[0] as string)).toMatchObject({ revision: 2 });
    expect(drawingOf(twice, ids[0] as string).clouds).toHaveLength(1);
  });

  it('a removed object gets a cloud at its old place; an object entering the volume is added', () => {
    const { doc, ids } = base();
    const removed = apply(doc, 'delete_building_element', { elementIds: ['equipment-2'] });
    expect(data<Update>(removed, 'update_drawings', {}).regenerated).toMatchObject([
      { id: ids[0], changedObjects: ['equipment-2'], revisionClouds: 1 },
    ]);
    const entered = move(doc, 'equipment-3', [-5000, 0]);
    expect(refresh(entered).outOfDate.map((row) => row.name)).toEqual(['AREA-A plan', 'AREA-B plan']);
  });

  it('redefining a label rule or the style makes the drawings that read it out of date', () => {
    let doc = apply(styled(), 'define_label_rule', { id: 'who', template: '{tag}' });
    doc = apply(doc, 'define_view_style', {
      id: 'by_rule',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true }, label: 'who' }],
    });
    doc = create(doc, { volume: ['AREA-A', 'AREA-B'], viewStyle: 'by_rule' }).doc;
    expect(refresh(doc).outOfDate).toEqual([]);
    const renamed = apply(doc, 'define_label_rule', { id: 'who', template: '{name}' });
    expect(refresh(renamed).outOfDate.map((row) => row.name)).toEqual(['AREA-A plan', 'AREA-B plan']);
    const restyled = apply(doc, 'define_view_style', {
      id: 'by_rule',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { hidden: true }, label: 'who' }],
    });
    expect(refresh(restyled).outOfDate).toHaveLength(2);
  });

  it('a property the style does not read does not make a drawing out of date', () => {
    const { doc } = base();
    const heavier = {
      ...doc,
      building: {
        ...doc.building!,
        elements: { ...doc.building!.elements, 'equipment-1': { ...doc.building!.elements['equipment-1']!, weight: 9999 } },
      },
    } as CadDocument;
    expect(refresh(heavier).outOfDate).toEqual([]);
  });

  it('a drawing whose volume is deleted is listed as source missing, skipped by update, never deleted', () => {
    const { doc, ids } = base();
    const gone = apply(doc, 'delete_space', { spaceId: 'AREA-B' });
    const list = refresh(gone);
    expect(list.sourceMissing).toMatchObject([{ id: ids[1], reason: expect.stringContaining('does not exist') }]);
    expect(list.drawings.map((row) => row.state)).toEqual(['current', 'source_missing']);
    const updated = execute(gone, 'update_drawings', {});
    expect(updated.data).toMatchObject({ skipped: [{ id: ids[1], code: 'DRW_SOURCE_MISSING' }], regenerated: [] });
    expect(updated.document).toBe(gone);
    expectRefusal(gone, 'export_volume_drawing', { drawingId: ids[1] }, 'DRW_SOURCE_MISSING');
    expectRefusal(gone, 'add_key_plan', { drawingId: ids[1], volumes: ['AREA-A'] }, 'DRW_SOURCE_MISSING');
  });

  it('deletes drawings by id or name, all or none, also those whose source is gone', () => {
    const { doc, ids } = base();
    const gone = apply(doc, 'delete_space', { spaceId: 'AREA-B' });
    const result = execute(gone, 'delete_drawings', { drawingIds: ['AREA-B plan'] });
    expect(result.affected).toEqual([ids[1]]);
    expect(result.data).toEqual({ removed: [{ id: ids[1], name: 'AREA-B plan' }] });
    expect(result.document.systems?.drawings?.drawingOrder).toEqual([ids[0]]);
    expect(Object.keys(result.document.systems?.drawings?.drawings ?? {})).toEqual([ids[0]]);
    expect(refresh(result.document)).toMatchObject({ checked: 1, sourceMissing: [] });
    expectRefusal(doc, 'delete_drawings', { drawingIds: [ids[0] as string, 'nope'] }, 'DRW_DRAWING_UNKNOWN', 'drawingIds');
    expect(apply(doc, 'delete_drawings', { drawingIds: [ids[0] as string, 'AREA-A plan'] }).systems?.drawings?.drawingOrder).toEqual([
      ids[1],
    ]);
  });

  it('refuses unknown drawings and a non-mm document', () => {
    const { doc } = base();
    expectRefusal(doc, 'refresh_drawings', { drawingIds: ['nope'] }, 'DRW_DRAWING_UNKNOWN');
    expectRefusal(doc, 'update_drawings', { drawingIds: ['nope'] }, 'DRW_DRAWING_UNKNOWN');
    expectRefusal({ ...doc, units: 'in' }, 'refresh_drawings', {}, 'DRW_UNITS_UNSUPPORTED');
    expectRefusal({ ...doc, units: 'in' }, 'update_drawings', {}, 'DRW_UNITS_UNSUPPORTED');
  });

  it('refuses to edit the layout of an out-of-date drawing (an edit never hides a model change)', () => {
    const { doc, ids } = base();
    const moved = move(doc, 'equipment-1', [0, 100]);
    expectRefusal(moved, 'add_key_plan', { drawingId: ids[0], volumes: ['AREA-A'] }, 'DRW_DRAWING_OUT_OF_DATE');
    expectRefusal(moved, 'set_drawing_template', { border: 'none' }, 'DRW_DRAWING_OUT_OF_DATE');
    expect(data<{ drawings: unknown[] }>(moved, 'set_drawing_template', { border: 'none', drawingIds: [ids[1]] }).drawings).toHaveLength(1);
  });

  it('joins the To Do List (SVC_DRAWING_OUT_OF_DATE with its fix) and check_integrity (dangling source)', () => {
    const { doc, ids } = base();
    const todo = (d: CadDocument): Array<{ code: string; state: string; fixCommand?: string; objectIds: string[] }> =>
      data<{ rows: Array<{ code: string; state: string; fixCommand?: string; objectIds: string[] }> }>(d, 'todo_list', {
        disciplines: ['drawings'],
      }).rows;
    expect(todo(doc)).toEqual([]);
    expect(todo(move(doc, 'equipment-1', [0, 100]))).toMatchObject([
      { code: 'SVC_DRAWING_OUT_OF_DATE', state: 'out_of_date', fixCommand: 'update_drawings', objectIds: [ids[0]] },
    ]);
    const gone = apply(doc, 'delete_space', { spaceId: 'AREA-B' });
    expect(todo(gone)).toMatchObject([{ code: 'DRW_SOURCE_MISSING', state: 'inconsistent', objectIds: [ids[1]] }]);
    const integrity = data<{ findings: Array<{ code: string; objectIds: string[]; repairable: boolean }> }>(gone, 'check_integrity', {});
    expect(integrity.findings).toMatchObject([{ code: 'INT_DANGLING_HOST', objectIds: [ids[1]], repairable: false }]);
    expect(data<{ findings: unknown[] }>(doc, 'check_integrity', {}).findings).toEqual([]);
    expect(data<{ total: number }>({ ...gone, units: 'in' }, 'todo_list', { disciplines: ['drawings'] }).total).toBe(0);
  });

  it('refreshes 200 drawings by hash only within the 2 s budget (PERF §9)', () => {
    let doc = styled();
    for (let index = 0; index < 200; index += 1) {
      const x = index * 100;
      doc = apply(doc, 'define_space', {
        name: `VOL-${index}`,
        kind: 'drawing_volume',
        box: { min: [x, -1000, 0], max: [x + 5000, 5000, 6000] },
      });
    }
    const volumes = Array.from({ length: 200 }, (_, index) => `VOL-${index}`);
    doc = create(doc, { volume: volumes, viewStyle: 'equip', paper: 'A3' }).doc;
    const started = performance.now();
    const list = refresh(doc);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(list).toMatchObject({ checked: 200, outOfDate: [] });
  }, 120_000);
});
