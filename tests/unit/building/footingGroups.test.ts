/** Combined footings, plinth, grout and base plates on add_footing (S3P-STR-17): geometry, follow, takeoff, IFC, load validation. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import type { FootingElement } from '@aec/building/types';
import type { TakeoffLine } from '@aec/building/quantities/takeoffBasics';
import type { IfcExport } from '@aec/building/exchange/ifcBuild';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { regenerateBuilding } from '@aec/building/evaluate/evaluateElements';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { rawBuilding } from './elementEdits';

const footingOf = (doc: CadDocument, id = 'footing-1'): FootingElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'footing') throw new Error(id);
  return element;
};

/** Ground level, HEB200 columns at (0,0) (member-1), (3000,0) (member-2) and a concrete column at (6000, 0) (column-1). */
function frame(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Ground', elevation: 0, height: 4000, makeActive: true });
  doc = apply(doc, 'add_steel_member', { profile: 'HEB200', role: 'column', start: [0, 0, 0], end: [0, 0, 4000] });
  doc = apply(doc, 'add_steel_member', { profile: 'HEB200', role: 'column', start: [3000, 0, 0], end: [3000, 0, 4000] });
  doc = apply(doc, 'add_column', { location: [6000, 0], width: 400, depth: 400 });
  return doc;
}

const volume = (doc: CadDocument, key: string): number | undefined =>
  (execute(doc, 'quantity_takeoff', {}).data as { lines: TakeoffLine[] }).lines.find((line) => line.key === key)?.quantity;

describe('combined footing', () => {
  it('is sized to the column group: footprints bounding box + edge on every side; centred on the group', () => {
    const doc = apply(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'] });
    const footing = footingOf(doc);
    expect(footing).toMatchObject({ location: [1500, 0], width: 3800, length: 800, thickness: 600, topOffset: -300 });
    expect(footing.combined).toEqual({
      columnIds: ['member-1', 'member-2'],
      edge: 300,
      feet: [
        [0, 0],
        [3000, 0],
      ],
    });
    expect(
      execute(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'], edge: 500, thickness: 800 }).document.building?.elements[
        'footing-1'
      ],
    ).toMatchObject({ width: 4200, length: 1200, thickness: 800 });
  });

  it('mixes steel and concrete columns and reports the carried columns in the summary', () => {
    const result = execute(frame(), 'add_footing', { columnIds: ['member-2', 'column-1'], edge: 200 });
    expect(result.summary).toBe('Added 1 pad footing(s) footing-1 (combined, carrying member-2, column-1).');
    expect(footingOf(result.document)).toMatchObject({ location: [4550, 0], width: 3700, length: 800 });
    expect(result.data).toEqual({ elementIds: ['footing-1'] });
  });

  it('follows its columns: moved column re-derives the pad, a deleted column leaves the group', () => {
    const doc = apply(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'] });
    const moved = apply(doc, 'update_steel_member', { memberId: 'member-2', start: [4000, 0, 0], end: [4000, 0, 4000] });
    expect(footingOf(moved)).toMatchObject({ location: [2000, 0], width: 4800 });
    expect(footingOf(moved).combined?.feet).toEqual([
      [0, 0],
      [4000, 0],
    ]);
    const reduced = apply(doc, 'delete_building_element', { elementIds: ['member-2'] });
    expect(footingOf(reduced).combined?.columnIds).toEqual(['member-1']);
    expect(footingOf(reduced)).toMatchObject({ location: [0, 0], width: 800, length: 800 });
    const empty = apply(reduced, 'delete_building_element', { elementIds: ['member-1'] });
    expect(footingOf(empty)).toMatchObject({ location: [0, 0], width: 800 });
  });

  it('refuses unknown or non-column ids, columns on another level, columns already on a footing and bad sizes', () => {
    const doc = frame();
    expectNoOp(execute(doc, 'add_footing', { columnIds: ['member-1', 'nope'] }), doc, 'not a column: nope');
    const withBeam = apply(doc, 'add_steel_member', { profile: 'IPE300', role: 'beam', start: [0, 0, 3000], end: [3000, 0, 3000] });
    expectNoOp(execute(withBeam, 'add_footing', { columnIds: ['member-1', 'member-3'] }), withBeam, 'not a column: member-3');
    const placed = apply(doc, 'add_footing', { columnIds: ['member-1', 'member-2'] });
    expectNoOp(execute(placed, 'add_footing', { columnIds: ['member-2', 'column-1'] }), placed, 'member-2 stands on footing-1');
    expectNoOp(execute(doc, 'add_footing', { columnIds: ['member-1'], width: 0 }), doc, 'must be > 0');
    expectNoOp(execute(doc, 'add_footing', { columnIds: [] }), doc, 'invalid params');
    expectNoOp(execute(doc, 'add_footing', { columnIds: ['member-1'], levelId: 'level-9' }), doc, 'level');
    let two = apply(doc, 'add_level', { name: 'Upper', elevation: 4000, height: 4000 });
    two = apply(two, 'add_steel_member', {
      profile: 'HEB200',
      role: 'column',
      start: [0, 5000, 0],
      end: [0, 5000, 4000],
      levelId: 'level-2',
    });
    expectNoOp(execute(two, 'add_footing', { columnIds: ['member-1', 'member-3'], levelId: 'level-1' }), two, 'not all on the level');
  });

  it('takes the level from its columns when levelId is omitted and is pure', () => {
    const doc = frame();
    expect(footingOf(apply(doc, 'add_footing', { columnIds: ['member-1'] })).levelId).toBe('level-1');
    expectPure(doc, () => execute(doc, 'add_footing', { columnIds: ['member-1', 'member-2'] }));
  });
});

describe('plinth, grout and base plates', () => {
  it('a single footing under a column gets a plinth (default: footprint + 2 x 100 mm) and a grout bed as extra bodies', () => {
    const doc = apply(frame(), 'add_footing', { location: [0, 0], plinthHeight: 250, grout: 30 });
    expect(footingOf(doc)).toMatchObject({ plinth: { width: 400, length: 400, height: 250 }, grout: 30 });
    expect(footingOf(doc).entityIds).toHaveLength(3);
    const entities = footingOf(doc).entityIds.map((id) => doc.entities[id] as unknown as { size: number[]; position: number[] });
    expect(entities[1]).toMatchObject({ size: [400, 400, 250], position: [0, 0, -300 + 125] });
    expect(entities[2]).toMatchObject({ size: [400, 400, 30], position: [0, 0, -300 + 250 + 15] });
  });

  it('grout alone is a bed of the plinth plan size on the pad; explicit plinth sizes win; no column: 500 mm', () => {
    const grouted = apply(frame(), 'add_footing', { location: [9000, 0], grout: 40, plinthWidth: 600, plinthLength: 700 });
    expect(footingOf(grouted).plinth).toEqual({ width: 600, length: 700, height: 0 });
    expect(footingOf(grouted).entityIds).toHaveLength(2);
    expect(footingOf(apply(frame(), 'add_footing', { location: [9000, 0], plinthHeight: 100 })).plinth).toMatchObject({
      width: 500,
      length: 500,
    });
  });

  it('a combined footing carries one plinth + grout per column foot; takeoff and IFC count them', () => {
    const doc = apply(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'], plinthHeight: 200, grout: 25 });
    expect(footingOf(doc).entityIds).toHaveLength(5);
    expect(volume(doc, 'footing.plinth.m3')).toBeCloseTo(2 * 0.4 * 0.4 * 0.2, 9);
    expect(volume(doc, 'footing.plinth.ea')).toBe(2);
    expect(volume(doc, 'footing.grout.m3')).toBeCloseTo(2 * 0.4 * 0.4 * 0.025, 9);
    expect(volume(doc, 'footing.concrete.m3')).toBeCloseTo(3.8 * 0.8 * 0.6, 9);
    const ifc = (execute(doc, 'export_ifc', {}).data as IfcExport).ifc;
    const footingRecord = ifc.split('\n').find((line) => line.includes('IFCFOOTING('));
    expect(footingRecord).toBeDefined();
    expect(ifc.match(/IFCEXTRUDEDAREASOLID\(/g)?.length).toBeGreaterThanOrEqual(5);
    const plain = (execute(frame(), 'export_ifc', {}).data as IfcExport).ifc;
    expect(plain).not.toContain('IFCFOOTING(');
  });

  it('plinth height 0 and grout 0 add nothing; negative values are invalid', () => {
    const doc = apply(frame(), 'add_footing', { location: [0, 0], plinthHeight: 0, grout: 0 });
    expect(footingOf(doc).plinth).toBeUndefined();
    expect(footingOf(doc).entityIds).toHaveLength(1);
    const base = frame();
    expectNoOp(execute(base, 'add_footing', { location: [0, 0], grout: -1 }), base, 'invalid params');
  });

  it('basePlate adds plates under the steel columns it carries; concrete-only footings say so', () => {
    const doc = execute(frame(), 'add_footing', { columnIds: ['member-1', 'member-2', 'column-1'], basePlate: true });
    expect(doc.summary).toContain('Added 2 base plate(s)');
    const plates = Object.values(doc.document.building?.elements ?? {}).filter((element) => element.category === 'plate');
    expect(plates).toHaveLength(2);
    expect(doc.affected.some((id) => id.startsWith('plate-'))).toBe(true);
    const concrete = execute(frame(), 'add_footing', { columnIds: ['column-1'], basePlate: true });
    expect(concrete.summary).toContain('No steel column on the footing: no base plate added.');
    const plated = apply(frame(), 'add_base_plates', { memberIds: ['member-1'] });
    const again = execute(plated, 'add_footing', { columnIds: ['member-1'], basePlate: true });
    expect(again.summary).toContain('Base plates not added');
    expect(again.affected.length).toBeGreaterThan(0);
  });

  it('underColumns with basePlate plates every column foot of the level', () => {
    const result = execute(frame(), 'add_footing', { underColumns: true, basePlate: true, plinthHeight: 100 });
    expect(result.summary).toContain('3 pad footing(s)');
    expect(result.summary).toContain('plinth 100 high');
    expect(result.summary).toContain('Added 2 base plate(s)');
  });

  it('an existing single footing is unchanged by the new options (no plinth, one body)', () => {
    const doc = apply(frame(), 'add_footing', { location: [0, 0] });
    expect(footingOf(doc)).not.toHaveProperty('plinth');
    expect(footingOf(doc).entityIds).toHaveLength(1);
    expect(execute(doc, 'add_footing', { location: [0, 0] }).summary).toContain('already has a footing');
  });
});

describe('footing group load validation', () => {
  const doc = apply(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'], plinthHeight: 200, grout: 25 });
  const mutate = (edit: (footing: Record<string, unknown>) => void): unknown => {
    const copy = rawBuilding(doc);
    edit(copy.elements['footing-1']!);
    return copy;
  };
  it('accepts a valid group and rejects malformed plinth, grout and combined fields', () => {
    expect(buildingErrors(doc.building)).toEqual([]);
    expect(buildingErrors(mutate((footing) => (footing['plinth'] = { width: 0, length: 1, height: 1 })))[0]).toMatch(/plinth must have/);
    expect(buildingErrors(mutate((footing) => (footing['plinth'] = 'x')))[0]).toMatch(/plinth must have/);
    expect(buildingErrors(mutate((footing) => delete footing['plinth']))[0]).toMatch(/grout must be a number > 0 and needs a plinth/);
    expect(buildingErrors(mutate((footing) => (footing['grout'] = -3)))[0]).toMatch(/grout must be/);
    expect(buildingErrors(mutate((footing) => (footing['combined'] = { columnIds: [], feet: [], edge: 0 })))[0]).toMatch(
      /combined must have/,
    );
    expect(buildingErrors(mutate((footing) => ((footing['combined'] as Record<string, unknown>)['feet'] = [[0, 0]])))[0]).toMatch(
      /one foot/,
    );
    expect(buildingErrors(mutate((footing) => ((footing['combined'] as Record<string, unknown>)['edge'] = -1)))[0]).toMatch(/edge >= 0/);
    expect(buildingErrors(mutate((footing) => (footing['combined'] = 3)))[0]).toMatch(/combined must have/);
  });
});

describe('save and load', () => {
  it('a combined footing with plinth and grout survives a round trip; regenerating again changes nothing', () => {
    const doc = apply(frame(), 'add_footing', { columnIds: ['member-1', 'member-2'], plinthHeight: 200, grout: 25 });
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(footingOf(loaded)).toEqual(footingOf(doc));
    expect(footingOf(loaded).entityIds).toHaveLength(5);
    const again = regenerateBuilding(loaded, loaded.building as NonNullable<typeof loaded.building>);
    expect(again.building).toEqual(loaded.building);
    expect(again.entities).toEqual(loaded.entities);
  });
});
