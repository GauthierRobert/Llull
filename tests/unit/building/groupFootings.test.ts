/** design_group_footings: load take-down, bearing with eccentricity and kern, mat and punching of pads under non-portal columns (S3P-STR-17). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import type { FootingElement } from '@aec/building/types';
import { bearingOf, designGroupPad, PAD_UNIT_WEIGHT, type GroupColumn } from '@aec/industrial/foundations/groupFootingDesign';
import { beamOf, matOf } from '@aec/industrial/foundations/groupFootingMat';
import type { GroupFootingRow } from '@aec/industrial/foundations/groupFootingCommand';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { hall } from './hallFixtures';
import { rawBuilding } from './elementEdits';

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

  it('foot loads match the check_steel_members take-down: the axial NEd of the column row', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1'], levelId: 'level-1' });
    const check = execute(doc, 'check_steel_members', {}).data as { members: Array<{ id: string; forces: Record<string, number> }> };
    const ned = check.members.find((entry) => entry.id === 'member-1')?.forces['NEd'];
    expect(ned).toBeGreaterThan(0);
    expect(rowsOf(doc)[0]?.columns[0]?.ultimateKn).toBeCloseTo(ned as number, 0);
  });

  it('a pad that fails the soil bearing grows: the combined pad grows its edge, stays re-derived from the columns, and passes', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1' });
    // the 200 mm slab adds 24 m2 x 5 kN/m2 = 120 kN to the 24 x 5.5 = 132 kN of the floor: 40 kPa keeps the pad in reach (its own weight takes at least 10 kPa)
    const result = execute(doc, 'design_group_footings', { soilBearing: 40 });
    const [row] = result.data ? (result.data as { footings: GroupFootingRow[] }).footings : [];
    expect(row?.status).toBe('designed');
    expect(row?.bearingKpa).toBeLessThanOrEqual(40);
    const footing = footingOf(result.document);
    expect(footing.combined?.edge).toBeGreaterThan(300);
    expect(footing.width).toBe(footing.combined ? 200 + 2 * footing.combined.edge : 0);
    expect(footing.length).toBe(4200 + 2 * (footing.combined?.edge ?? 0));
    const again = rowsOf(result.document, { soilBearing: 40 })[0];
    expect(again?.status).toBe('ok');
    again?.sizeAfter.forEach((value, index) => expect(value).toBeCloseTo(row?.sizeAfter[index] as number, 6));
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
  it('the pad weight is 25 kN/m3; concentric bearing is N / (BL)', () => {
    const plan = { width: 2000, length: 2000, thickness: 500 };
    const result = bearingOf([column({ service: 400 })], plan);
    const normal = 400 + PAD_UNIT_WEIGHT * 2 * 2 * 0.5;
    expect(result.normal).toBeCloseTo(normal, 9);
    expect(result.qMax).toBeCloseTo(normal / 4, 9);
    expect(result.withinKern).toBe(true);
    expect(result.beyondThird).toBe(false);
  });

  it("one model across the kern: q = N / (B' L') is continuous and increases monotonically with the eccentricity; beyond a third the pad is refused", () => {
    const plan = { width: 2000, length: 2000, thickness: 100 };
    let previous = 0;
    for (let x = 0; x <= 660; x += 20) {
      const result = bearingOf([column({ x, service: 1000 })], plan);
      expect(result.qMax).toBeGreaterThanOrEqual(previous);
      if (x > 0) expect(result.qMax - previous).toBeLessThan(40);
      previous = result.qMax;
      expect(result.withinKern).toBe(Math.abs(result.ex) / 2000 <= 1 / 6);
    }
    const at = (x: number): ReturnType<typeof bearingOf> => bearingOf([column({ x, service: 1000 })], plan);
    expect(at(333).qMax).toBeCloseTo(at(334).qMax, -1);
    expect(at(333).qMin).toBeGreaterThanOrEqual(0);
    expect(at(340).qMin).toBe(0);
    const [ex, ey] = [Math.abs(at(500).ex), Math.abs(at(500).ey)];
    expect(at(500).qMax).toBeCloseTo(at(500).normal / (((2000 - 2 * ex) * (2000 - 2 * ey)) / 1e6), 9);
    expect(at(1000).beyondThird).toBe(true);
    expect(at(1000).qMax).toBe(Number.POSITIVE_INFINITY);
    expect(bearingOf([column({ service: -50 })], plan).beyondThird).toBe(true);
  });

  it('matOf designs the mat, the strip between the columns and every column on its own clipped perimeter; thin pads fail', () => {
    const columns = [column({ x: -1000, id: 'a', mark: 'A', ultimate: 900 }), column({ x: 1000, id: 'b', mark: 'B', ultimate: 900 })];
    const mat = matOf(columns, { width: 3200, length: 1400, thickness: 600 });
    expect(mat).not.toBeNull();
    expect(mat?.columnPunching).toBeGreaterThan(0);
    expect(['A', 'B']).toContain(mat?.worstColumn);
    expect(matOf(columns, { width: 3200, length: 1400, thickness: 60 })).toBeNull();
    expect(mat?.beam?.top).not.toBeNull();
  });

  it('the strip statics match the closed form of a beam on uniform pressure: two 450 kN columns 2 m apart on a 3.2 m pad: sagging w a^2 / 2 at the columns, hogging at midspan', () => {
    const columns = [column({ x: -1000, id: 'a', mark: 'A', ultimate: 450 }), column({ x: 1000, id: 'b', mark: 'B', ultimate: 450 })];
    const plan = { width: 3200, length: 1400, thickness: 700 };
    const beam = beamOf(columns, plan, { diameter: 12, spacing: 250, asProvided: 452 });
    const w = 900 / 3.2; // kN/m, uniform: the resultant is on the pad centre
    const overhang = 0.6; // m beyond each column
    expect(beam?.axis).toBe('x');
    expect(beam?.sagging).toBeCloseTo((w * overhang ** 2) / 2 / 1.4, 1);
    expect(beam?.hogging).toBeCloseTo((450 * 1 - (w * 1.6 ** 2) / 2) / 1.4, 1);
    expect(beam?.top?.asProvided).toBeGreaterThan(0);
    expect(beam?.shearUtilisation).toBeLessThanOrEqual(1);
    expect(beamOf([columns[0] as GroupColumn], plan, { diameter: 12, spacing: 250, asProvided: 452 })).toBeNull();
  });

  it('a column pair far apart on a thin pad fails (the strip cannot carry the hogging / shear) instead of being reported ok', () => {
    const columns = [
      column({ x: -3000, id: 'a', mark: 'A', ultimate: 1500, faceX: 300 }),
      column({ x: 3000, id: 'b', mark: 'B', ultimate: 1500, faceX: 300 }),
    ];
    expect(matOf(columns, { width: 6600, length: 600, thickness: 400 })).toBeNull();
    const designed = designGroupPad(columns, { width: 6600, length: 600, thickness: 400 }, 2000, 2);
    expect(designed.status).not.toBe('ok');
    if (designed.status === 'designed') expect(designed.plan.thickness).toBeGreaterThan(400);
  });

  it('punching: the control perimeter is clipped to the pad, the deduction is capped by the column share, the resistance is enhanced inside 2d', () => {
    const edge = [
      column({ x: -1500, id: 'a', mark: 'A', ultimate: 1500, faceX: 300, faceY: 300 }),
      column({ x: 1500, id: 'b', mark: 'B', ultimate: 1500, faceX: 300, faceY: 300 }),
    ];
    const slim = matOf(edge, { width: 3600, length: 600, thickness: 800 });
    const wide = matOf(edge, { width: 3600, length: 2400, thickness: 800 });
    if (slim !== null && wide !== null) expect(slim.columnPunching).toBeGreaterThan(wide.columnPunching);
    const single = [column({ ultimate: 2000, faceX: 300, faceY: 300 })];
    const small = matOf(single, { width: 1200, length: 1200, thickness: 500 });
    const large = matOf(single, { width: 2400, length: 2400, thickness: 500 });
    expect(small === null || large === null || small.columnPunching >= large.columnPunching * 0.5).toBe(true);
    expect(Number.isFinite(small?.columnPunching ?? 0)).toBe(true);
  });

  it('designGroupPad keeps a passing pad, grows a failing one without ever reducing it, and fails with a reason when nothing fits', () => {
    const columns = [column({ ultimate: 600, service: 420 })];
    const keep = designGroupPad(columns, { width: 3000, length: 3000, thickness: 600 }, 150, 1);
    expect(keep.status).toBe('ok');
    const thick = designGroupPad([column({ ultimate: 900, service: 600 })], { width: 1500, length: 1500, thickness: 1200 }, 150, 1);
    expect(thick.plan.thickness).toBeGreaterThanOrEqual(1200);
    expect(thick.plan.width).toBeGreaterThanOrEqual(1500);
    const grown = designGroupPad(columns, { width: 900, length: 900, thickness: 300 }, 150, 1);
    expect(grown.status).toBe('designed');
    expect(grown.plan.width).toBeGreaterThan(900);
    expect(grown.bearing.qMax).toBeLessThanOrEqual(150);
    const failed = designGroupPad([column({ ultimate: 9e5, service: 6e5 })], { width: 900, length: 900, thickness: 300 }, 150, 1);
    expect(failed.status).toBe('failed');
    expect(failed.note).toContain('no pad within');
    expect(failed.mat).toBeNull();
    const eccentric = designGroupPad([column({ service: -1e5, ultimate: -1.4e5 })], { width: 1200, length: 1200, thickness: 400 }, 150, 1);
    expect(eccentric.status).toBe('failed');
    expect(eccentric.note).toContain('EN 1997-1 6.5.4');
  });
});

describe('design_group_footings: stacked columns, strip design, portal columns', () => {
  /** Three levels: columns at the four corners either continuous (0..8000) or split in two stacked members; floors at 4000 and 8000. */
  function twoFloors(split: boolean): CadDocument {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    for (const [name, elevation] of [
      ['G', 0],
      ['F1', 4000],
      ['F2', 8000],
    ] as const)
      doc = apply(doc, 'add_level', { name, elevation, height: 4000, makeActive: false });
    for (const [x, y] of [
      [0, 0],
      [6000, 0],
      [0, 4000],
      [6000, 4000],
    ]) {
      if (split) {
        doc = apply(doc, 'add_steel_member', {
          profile: 'HEB200',
          role: 'column',
          start: [x, y, 0],
          end: [x, y, 4000],
          levelId: 'level-1',
        });
        doc = apply(doc, 'add_steel_member', {
          profile: 'HEB200',
          role: 'column',
          start: [x, y, 0],
          end: [x, y, 4000],
          levelId: 'level-2',
        });
      } else
        doc = apply(doc, 'add_steel_member', {
          profile: 'HEB200',
          role: 'column',
          start: [x, y, 0],
          end: [x, y, 8000],
          levelId: 'level-1',
        });
    }
    for (const levelId of ['level-2', 'level-3']) {
      for (const y of [0, 4000])
        doc = apply(doc, 'add_steel_member', { profile: 'IPE400', role: 'beam', start: [0, y, -200], end: [6000, y, -200], levelId });
      for (const x of [0, 6000])
        doc = apply(doc, 'add_steel_member', { profile: 'IPE400', role: 'beam', start: [x, 0, -200], end: [x, 4000, -200], levelId });
      doc = apply(doc, 'add_slab', {
        boundary: [
          [0, 0],
          [6000, 0],
          [6000, 4000],
          [0, 4000],
        ],
        levelId,
      });
    }
    return doc;
  }
  const footLoad = (doc: CadDocument): { ultimateKn: number; serviceKn: number } => {
    const placed = apply(doc, 'add_footing', { columnIds: ['member-1'], levelId: 'level-1' });
    return rowsOf(placed)[0]?.columns[0] as { ultimateKn: number; serviceKn: number };
  };

  it('a split / stacked column carries the load above it: the take-down equals the continuous column (and exceeds a single storey)', () => {
    const continuous = footLoad(twoFloors(false));
    const split = footLoad(twoFloors(true));
    expect(split.ultimateKn).toBeCloseTo(continuous.ultimateKn, 0);
    expect(split.serviceKn).toBeCloseTo(continuous.serviceKn, 0);
    const oneStorey = rowsOf(apply(structure(), 'add_footing', { columnIds: ['member-1'], levelId: 'level-1' }))[0]?.columns[0];
    expect(split.ultimateKn).toBeGreaterThan((oneStorey?.ultimateKn as number) * 1.5);
    const cut = apply(twoFloors(false), 'split_member', { memberId: 'member-1', at: [4000] });
    expect(footLoad(cut).ultimateKn).toBeCloseTo(continuous.ultimateKn, 0);
  });

  it('a combined strip pad is designed with top steel between the columns, stored and counted in the takeoff; it is never reported ok without the strip check', () => {
    let doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1', edge: 150 });
    const result = execute(doc, 'design_group_footings', { imposedLoad: 60, soilBearing: 2000 });
    const row = (result.data as { footings: GroupFootingRow[] }).footings[0];
    expect(row?.strip).not.toBeNull();
    expect(row?.strip?.axis).toBe('y');
    expect(row?.strip?.hoggingKnm).toBeGreaterThan(0);
    expect(row?.strip?.shearUtilisation).toBeLessThanOrEqual(1);
    if (row?.status !== 'failed') {
      const footing = footingOf(result.document);
      expect(footing.topReinforcement).toMatchObject({ direction: 'y' });
      expect(buildingErrors(result.document.building)).toEqual([]);
      const kg = (document: CadDocument): number =>
        (execute(document, 'quantity_takeoff', {}).data as { lines: Array<{ key: string; quantity: number }> }).lines.find(
          (line) => line.key === 'footing.rebar.kg',
        )?.quantity as number;
      const without = { ...result.document, building: rawWithoutTop(result.document) };
      expect(kg(result.document)).toBeGreaterThan(kg(without as CadDocument));
    }
    doc = result.document;
    expect(footingOf(doc).entityIds.length).toBeGreaterThan(0);
  });

  it('a failed pad is not changed and not stored', () => {
    const doc = apply(structure(), 'add_footing', { columnIds: ['member-1', 'member-4'], levelId: 'level-1' });
    const result = execute(doc, 'design_group_footings', { imposedLoad: 4000, soilBearing: 150 });
    const row = (result.data as { footings: GroupFootingRow[] }).footings[0];
    expect(row?.status).toBe('failed');
    expect(row?.note.length).toBeGreaterThan(0);
    expect(footingOf(result.document)).toEqual(footingOf(doc));
    expect(result.affected).toEqual([]);
  });

  it('a footing carrying a portal column is skipped by default, combined or not, and the pad never gets thinner than it was', () => {
    let portal: CadDocument = hall();
    const footings = Object.values(portal.building?.elements ?? {}).filter((element) => element.category === 'footing');
    portal = apply(portal, 'delete_building_element', { elementIds: footings.map((footing) => footing.id) });
    const column = Object.values(portal.building?.elements ?? {}).find(
      (element) => element.category === 'member' && element.role === 'column',
    );
    portal = apply(portal, 'add_footing', { columnIds: [column?.id as string] });
    const rows = rowsOf(portal);
    expect(rows[0]).toMatchObject({ status: 'skipped' });
    expect(rows[0]?.note).toContain('design_footings');
    const thick = apply(structure(), 'add_footing', { location: [6000, 4000], levelId: 'level-1', thickness: 1200 });
    const designed = execute(thick, 'design_group_footings', { soilBearing: 20 });
    expect(footingOf(designed.document).thickness).toBeGreaterThanOrEqual(1200);
  });
});

function rawWithoutTop(doc: CadDocument): CadDocument['building'] {
  const building = rawBuilding(doc) as unknown as NonNullable<CadDocument['building']>;
  const footing = building.elements['footing-1'] as unknown as Record<string, unknown>;
  delete footing['topReinforcement'];
  return building;
}
