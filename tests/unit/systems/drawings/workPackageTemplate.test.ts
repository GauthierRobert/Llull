/** `set_drawing_template` over a work package (S3P-DRW-11, FR-S3P-38 / FR-SVC-26): the drawings of a package are the volume drawings of its spaces and the query drawings of its objects, descendants included. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { create, drawingOf, styled } from './fixtures';

interface Template {
  drawings: Array<{ id: string; name: string; border: string; paper: string }>;
}

/** Volume drawings AREA-A / AREA-B, a query drawing of the drum V-101, and packages: CWA-1 > CWP-A (space AREA-A), CWP-B (space AREA-B and object V-101's element), CWP-EMPTY. */
function scene(): { doc: CadDocument; ids: Record<string, string> } {
  const volumes = create(styled(), { volume: ['AREA-A', 'AREA-B'], viewStyle: 'equip' });
  const query = execute(volumes.doc, 'create_drawings_by_query', {
    query: { kind: 'equipment', properties: { tag: 'V-101' } },
    viewStyle: 'equip',
  });
  let doc = query.document;
  const objectId = (query.data as { drawings: Array<{ objectId?: string }> }).drawings[0]?.objectId;
  const drum = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'equipment' && element.mark === 'V-101');
  doc = apply(doc, 'define_work_package', { id: 'CWA-1', kind: 'cwa' });
  doc = apply(doc, 'define_work_package', { id: 'CWP-A', kind: 'cwp', parentId: 'CWA-1', members: { spaceIds: ['AREA-A'] } });
  doc = apply(doc, 'define_work_package', {
    id: 'CWP-B',
    kind: 'cwp',
    parentId: 'CWA-1',
    members: { objectIds: [drum?.id ?? objectId ?? ''] },
  });
  doc = apply(doc, 'define_work_package', { id: 'CWP-EMPTY', kind: 'cwp', parentId: 'CWA-1' });
  return { doc, ids: Object.fromEntries(volumes.rows.map((row) => [row.name, row.id]).concat([['V-101 plan', query.affected[0] ?? '']])) };
}

describe('set_drawing_template { workPackageId }', () => {
  const s = scene();

  it('switches only the drawings of the package: the volume drawing of its space, not the others', () => {
    const result = data<Template>(s.doc, 'set_drawing_template', { workPackageId: 'CWP-A', border: 'none', paper: 'A3' });
    expect(result.drawings.map((row) => [row.name, row.border, row.paper])).toEqual([['AREA-A plan', 'none', 'A3']]);
  });

  it('the package of an object takes the query drawing of that object', () => {
    const switched = apply(s.doc, 'set_drawing_template', { workPackageId: 'CWP-B', border: 'none' });
    expect(drawingOf(switched, s.ids['V-101 plan'] as string).border).toBe('none');
    expect(drawingOf(switched, s.ids['AREA-A plan'] as string).border).toBe('frame');
    expect(drawingOf(switched, s.ids['AREA-B plan'] as string).border).toBe('frame');
  });

  it('a work area covers the drawings of the packages below it', () => {
    const result = data<Template>(s.doc, 'set_drawing_template', { workPackageId: 'CWA-1', paper: 'A2' });
    expect(result.drawings.map((row) => row.name).sort()).toEqual(['AREA-A plan', 'V-101 plan']);
    expect(result.drawings.every((row) => row.paper === 'A2')).toBe(true);
  });

  it('with drawingIds too, only the named drawings that belong to the package are switched', () => {
    const result = data<Template>(s.doc, 'set_drawing_template', {
      workPackageId: 'CWA-1',
      drawingIds: ['V-101 plan', 'AREA-B plan'],
      border: 'none',
    });
    expect(result.drawings.map((row) => row.name)).toEqual(['V-101 plan']);
  });

  it('names the drawings it skipped because they are outside the package', () => {
    const result = execute(s.doc, 'set_drawing_template', {
      workPackageId: 'CWA-1',
      drawingIds: ['V-101 plan', 'AREA-B plan'],
      border: 'none',
    });
    expect(result.summary).toContain('skipped 1 named drawing(s) outside the package: AREA-B plan');
    expect((result.data as { skipped: Array<{ name: string }> }).skipped.map((row) => row.name)).toEqual(['AREA-B plan']);
  });

  it('summary names the package and the count; revision and the other drawings stay', () => {
    const result = execute(s.doc, 'set_drawing_template', { workPackageId: 'CWP-A', border: 'none' });
    expect(result.summary).toBe('Set border none on 1 drawing(s) of work package CWP-A.');
    expect(result.affected).toEqual([s.ids['AREA-A plan']]);
    expect(drawingOf(result.document, s.ids['AREA-A plan'] as string).revision).toBe(0);
  });

  it('is pure', () => {
    const before = structuredClone(s.doc);
    execute(s.doc, 'set_drawing_template', { workPackageId: 'CWP-A', border: 'none' });
    expect(s.doc).toEqual(before);
  });

  it('refuses an unknown package, a package without drawings and a hostile id, leaving the document unchanged', () => {
    expectRefusal(s.doc, 'set_drawing_template', { workPackageId: 'NOPE', border: 'none' }, 'DRW_WORK_PACKAGE_UNKNOWN', 'workPackageId');
    expectRefusal(s.doc, 'set_drawing_template', { workPackageId: '__proto__', border: 'none' }, 'CMD_RESERVED_ID');
    expectRefusal(s.doc, 'set_drawing_template', { workPackageId: 'CWP-EMPTY', border: 'none' }, 'DRW_NO_DRAWINGS');
    expectRefusal(
      s.doc,
      'set_drawing_template',
      { workPackageId: 'CWP-A', drawingIds: ['AREA-B plan'], border: 'none' },
      'DRW_NO_DRAWINGS',
    );
  });

  it('an out-of-date drawing of the package blocks the switch, one outside it does not', () => {
    const moved = apply(s.doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    expectRefusal(moved, 'set_drawing_template', { workPackageId: 'CWP-A', border: 'none' }, 'DRW_DRAWING_OUT_OF_DATE');
    expect(data<Template>(moved, 'set_drawing_template', { workPackageId: 'CWP-B', border: 'none' }).drawings).toHaveLength(1);
  });
});
