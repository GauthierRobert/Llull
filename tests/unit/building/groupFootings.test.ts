/** design_group_footings: load take-down, bearing with eccentricity and kern, mat and punching of pads under non-portal columns (S3P-STR-17). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import type { FootingElement } from '@aec/building/types';
import { bearingOf, designGroupPad, matOf, PAD_UNIT_WEIGHT, type GroupColumn } from '@aec/industrial/foundations/groupFootingDesign';
import type { GroupFootingRow } from '@aec/industrial/foundations/groupFootingCommand';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { hall } from './hallFixtures';

const footingOf = (doc: CadDocument, id = 'footing-1'): FootingElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'footing') throw new Error(id);
  return element;
};

/** Columns member-1..4 at (0,0) (6000,0) (0,4000) (6000,4000) carrying a 6 x 4 m floor on IPE400 beams. */
function structure(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Ground', elevation: 0, height: 4000, makeActive: false });
  doc = apply(doc, 'add_level', { name: 'Floor', elevation: 4000, height: 4000, makeActive: false });
  for (const [x, y] of [
    [0, 0],
    [6000, 0],
    [0, 4000],
    [6000, 4000],
  ])
    doc = apply(doc, 'add_steel_member', { profile: 'HEB200', role: 'column', start: [x, y, 0], end: [x, y, 4000], levelId: 'level-1' });
  for (const y of [0, 4000])
    doc = apply(doc, 'add_steel_member', {
      profile: 'IPE400',
      role: 'beam',
      start: [0, y, -200],
      end: [6000, y, -200],
      levelId: 'level-2',
    });
  for (const x of [0, 6000])
    doc = apply(doc, 'add_steel_member', {
      profile: 'IPE400',
      role: 'beam',
      start: [x, 0, -200],
      end: [x, 4000, -200],
      levelId: 'level-2',
    });
  return apply(doc, 'add_slab', {
    boundary: [
      [0, 0],
      [6000, 0],
      [6000, 4000],
      [0, 4000],
    ],
    levelId: 'level-2',
  });
}

const rowsOf = (doc: CadDocument, params: Record<string, unknown> = {}): GroupFootingRow[] =>
  (execute(doc, 'design_group_footings', params).data as { footings: GroupFootingRow[] }).footings;

const column = (over: Partial<GroupColumn>): GroupColumn => ({
  id: 'c',
  mark: 'C',
  x: 0,
  y: 0,
  faceX: 200,
  faceY: 200,
  ultimate: 500,
  service: 350,
  ...over,
});

describe('design_group_footings (commands)', () => {
  it('takes the foot loads of the member analysis: combined pad under two columns, symmetric, inside the kern, mat designed', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1' });
    const result = execute(doc, 'design_group_footings', {});
    const [row] = rowsOf(doc);
    expect(row).toMatchObject({
      id: 'footing-1',
      kind: 'combined',
      status: 'ok',
      withinKern: true,
      eccentricityMm: [0, 0],
      allowableKpa: 150,
    });
    expect(row?.columns.map((entry) => entry.id)).toEqual(['member-1', 'member-3']);
    expect(row?.columns[0]?.ultimateKn).toBeGreaterThan(row?.columns[0]?.serviceKn as number);
    expect(row?.bar).toMatch(/^H\d+ @ \d+$/);
    expect(result.affected).toEqual(['footing-1', ...footingOf(result.document).entityIds].filter((id) => result.affected.includes(id)));
    expect(footingOf(result.document).reinforcement).toBeDefined();
    expect(result.summary).toContain('Designed 1 of 1 footing(s)');
    expect(buildingErrors(result.document.building)).toEqual([]);
  });

  it('foot loads match the check_steel_members take-down (axial of the column row)', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1'], levelId: 'level-1' });
    const check = execute(doc, 'check_steel_members', {}).data as {
      members: Array<{ id: string; NEd?: number; values?: Record<string, number> }>;
    };
    const row = rowsOf(doc)[0];
    const member = check.members.find((entry) => entry.id === 'member-1');
    const ned = member?.NEd ?? member?.values?.['NEd'];
    if (ned !== undefined) expect(row?.columns[0]?.ultimateKn).toBeCloseTo(ned, 0);
    expect(row?.columns[0]?.ultimateKn).toBeGreaterThan(0);
  });

  it('a pad that fails the soil bearing grows: the combined pad grows its edge, stays re-derived from the columns, and passes', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1' });
    const result = execute(doc, 'design_group_footings', { soilBearing: 25 });
    const [row] = result.data ? (result.data as { footings: GroupFootingRow[] }).footings : [];
    expect(row?.status).toBe('designed');
    expect(row?.bearingKpa).toBeLessThanOrEqual(25);
    const footing = footingOf(result.document);
    expect(footing.combined?.edge).toBeGreaterThan(300);
    expect(footing.width).toBe(footing.combined ? 200 + 2 * footing.combined.edge : 0);
    expect(footing.length).toBe(4200 + 2 * (footing.combined?.edge ?? 0));
    const again = rowsOf(result.document, { soilBearing: 25 })[0];
    expect(again?.status).toBe('ok');
    expect(again?.sizeAfter).toEqual(row?.sizeAfter);
  });

  it('three columns in an L put the resultant off the pad centre: biaxial eccentricity, outside the kern, effective-area bearing', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3', 'member-4'], levelId: 'level-1' });
    const [row] = rowsOf(doc, { imposedLoad: 400 });
    expect(row?.eccentricityMm[0]).not.toBe(0);
    expect(row?.eccentricityMm[1]).not.toBe(0);
    expect(row?.withinKern).toBe(false);
    expect(row?.bearingKpa).toBeGreaterThan(0);
  });

  it('a single pad under a non-portal column is concentric and grows in plan with the soil limit', () => {
    const doc = apply(structure(), 'add_footing', { location: [6000, 4000], levelId: 'level-1' });
    const [row] = rowsOf(doc);
    expect(row).toMatchObject({ kind: 'single', eccentricityMm: [0, 0], withinKern: true });
    const grown = execute(doc, 'design_group_footings', { soilBearing: 20 });
    expect(footingOf(grown.document).width).toBeGreaterThan(1500);
    expect(footingOf(grown.document).width).toBe(footingOf(grown.document).length);
  });

  it('apply false reports only; the document is the same object and nothing is affected', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1' });
    const result = execute(doc, 'design_group_footings', { apply: false, soilBearing: 25 });
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.summary).toContain('report only');
    expectPure(doc, () => execute(doc, 'design_group_footings', {}));
  });

  it('leaves portal-frame pads to design_footings (skipped when named) and reports a concrete column pad as not loaded', () => {
    const portal = hall();
    const rows = rowsOf(portal);
    const skipped = rows.filter((row) => row.status === 'skipped');
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.every((row) => row.note.includes('design_footings'))).toBe(true);
    expect(rows.length).toBeGreaterThan(skipped.length);
    const named = rowsOf(portal, { footingIds: [skipped[0]?.id as string] });
    expect(named[0]?.status).not.toBe('skipped');
    let doc = apply(structure(), 'add_column', { location: [9000, 0], width: 400, depth: 400, levelId: 'level-1' });
    doc = apply(doc, 'add_footing', { columnIds: ['column-1'], levelId: 'level-1' });
    const concreteRows = rowsOf(doc, { footingIds: ['footing-1'] });
    expect(concreteRows[0]).toMatchObject({ status: 'skipped' });
    expect(concreteRows[0]?.note).toContain('concrete column');
  });

  it('refuses bad input with a no-op: soil, loads, level, unknown footing, nothing to design', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1'], levelId: 'level-1' });
    expectNoOp(execute(doc, 'design_group_footings', { soilBearing: 0 }), doc, 'soilBearing must be');
    expectNoOp(execute(doc, 'design_group_footings', { floorDeadLoad: -1 }), doc, 'must be numbers >= 0');
    expectNoOp(execute(doc, 'design_group_footings', { levelId: 'level-9' }), doc, 'level');
    expectNoOp(execute(doc, 'design_group_footings', { footingIds: ['footing-9'] }), doc, 'no footing footing-9');
    expectNoOp(execute(doc, 'design_group_footings', { levelId: 'level-2' }), doc, 'no footing to design');
    const empty = structure();
    expectNoOp(execute(empty, 'design_group_footings', {}), empty, 'no footing to design');
  });
});

describe('bearing, mat and sizing (closed forms)', () => {
  it('inside the kern the pressure is linear: q = N/(BL) (1 +- 6 e/B); the pad weight is 25 kN/m3', () => {
    const plan = { width: 2000, length: 2000, thickness: 500 };
    const weight = PAD_UNIT_WEIGHT * 2 * 2 * 0.5;
    const result = bearingOf([column({ x: 100, service: 400 })], plan);
    const normal = 400 + weight;
    const ex = (400 * 100) / normal;
    expect(result.normal).toBeCloseTo(normal, 9);
    expect(result.ex).toBeCloseTo(ex, 9);
    expect(result.withinKern).toBe(true);
    expect(result.qMax).toBeCloseTo((normal / 4) * (1 + (6 * ex) / 2000), 9);
    expect(result.qMin).toBeCloseTo((normal / 4) * (1 - (6 * ex) / 2000), 9);
  });

  it('outside the kern the effective area carries the load; a resultant at the edge gives infinite pressure', () => {
    const plan = { width: 2000, length: 2000, thickness: 300 };
    const out = bearingOf([column({ x: 500, y: 300, service: 1000 })], plan);
    expect(out.withinKern).toBe(false);
    expect(out.method).toBe('effective area');
    const [ex, ey] = [Math.abs(out.ex), Math.abs(out.ey)];
    expect(out.qMax).toBeCloseTo(out.normal / (((2000 - 2 * ex) * (2000 - 2 * ey)) / 1e6), 9);
    expect(out.qMin).toBe(0);
    expect(bearingOf([column({ x: 1100, service: 1000 })], plan).qMax).toBe(Number.POSITIVE_INFINITY);
  });

  it('matOf designs the mat and checks every column on its own perimeter; thin pads fail', () => {
    const columns = [column({ x: -1000, id: 'a', mark: 'A', ultimate: 900 }), column({ x: 1000, id: 'b', mark: 'B', ultimate: 900 })];
    const mat = matOf(columns, { width: 3200, length: 1400, thickness: 600 });
    expect(mat).not.toBeNull();
    expect(mat?.columnPunching).toBeGreaterThan(0);
    expect(['A', 'B']).toContain(mat?.worstColumn);
    expect(matOf(columns, { width: 3200, length: 1400, thickness: 60 })).toBeNull();
  });

  it('designGroupPad keeps a passing pad, grows a failing one to the smallest volume and reports failure when nothing fits', () => {
    const columns = [column({ ultimate: 600, service: 420 })];
    const keep = designGroupPad(columns, { width: 3000, length: 3000, thickness: 600 }, 150, 1);
    expect(keep.status).toBe('ok');
    const grown = designGroupPad(columns, { width: 900, length: 900, thickness: 300 }, 150, 1);
    expect(grown.status).toBe('designed');
    expect(grown.plan.width).toBeGreaterThan(900);
    expect(grown.bearing.qMax).toBeLessThanOrEqual(150);
    const failed = designGroupPad([column({ ultimate: 9e5, service: 6e5 })], { width: 900, length: 900, thickness: 300 }, 150, 1);
    expect(failed.status).toBe('failed');
    expect(failed.note).toContain('no pad within');
    expect(failed.mat).toBeNull();
  });
});
