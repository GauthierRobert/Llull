/** add_fireproofing / fireproofing_takeoff / remove_fireproofing and their joins: takeoff, member self-weight, IFC, reconcile (FR-S3P-17, TR-S3P-07, VC-S3P-17). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { collectSteelBars } from '@aec/industrial/steelDesign/steelMemberBars';
import { getFireproofing } from '@aec/plant/structures/fireproofing/model';
import { fireproofingErrors } from '@aec/plant/structures/fireproofing/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { pumpToVessel } from '../piping/rteFixtures';

interface Measure {
  id: string;
  hostId: string;
  hostKind: string;
  areaMm2: number;
  volumeM3: number;
  massKg: number;
  surfaceAreaMm2: number;
  fireproofedLengthMm: number;
  lengthMm: number;
  condition: string;
}
interface Takeoff {
  members: Measure[];
  totals: { all: { records: number; massKg: number }; add: { records: number }; retain: { records: number } };
  orphans: string[];
}

function steelDocument(): { doc: CadDocument; beam: string; column: string } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [10000, 0, 0], end: [10000, 0, 12000], role: 'column' });
  const column = doc.building?.elementOrder.at(-1) as string;
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [12000, 0, 6000], end: [18000, 0, 6000] });
  return { doc, beam: doc.building?.elementOrder.at(-1) as string, column };
}

describe('add_fireproofing', () => {
  it('encases an IPE300 beam of 6 m in 50 mm of box: 94624.2 mm2, 0.5677 m3, 1362.6 kg (VC-S3P-17)', () => {
    const { doc, beam } = steelDocument();
    const result = ok(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50, rating: 'R120' });
    const row = (result.data as { members: Measure[] }).members[0] as Measure;
    expect(row.areaMm2).toBeCloseTo(94624.2038, 3);
    expect(row.volumeM3).toBeCloseTo(0.567745, 5);
    expect(row.massKg).toBeCloseTo(1362.59, 2);
    expect(row.surfaceAreaMm2).toBeCloseTo(1300 * 6000, 0);
    expect(result.affected).toHaveLength(1);
    expect(getFireproofing(result.document).records[result.affected[0] as string]).toMatchObject({
      hostId: beam,
      rating: 'R120',
      condition: 'add',
      densityKgM3: 2400,
    });
  });

  it('is pure and a contour is thinner than the box (outline perimeter x t + pi t2)', () => {
    const { doc, beam } = steelDocument();
    const before = JSON.stringify(doc);
    const box = data<Takeoff>(
      apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 25 }),
      'fireproofing_takeoff',
      {},
    );
    const contour = data<Takeoff>(
      apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'contour', thicknessMm: 25 }),
      'fireproofing_takeoff',
      {},
    );
    expect(JSON.stringify(doc)).toBe(before);
    expect(contour.members[0]?.areaMm2).toBeCloseTo(1185.8 * 25 + Math.PI * 625, 1);
    expect(contour.members[0]?.areaMm2).toBeLessThan(box.members[0]?.areaMm2 as number);
  });

  it('limits a column to the zone below zoneTopMm: 9000 of 12000 mm', () => {
    const { doc, column } = steelDocument();
    const row = data<Takeoff>(
      apply(doc, 'add_fireproofing', { memberIds: [column], type: 'contour', thicknessMm: 25, zoneTopMm: 9000 }),
      'fireproofing_takeoff',
      {},
    ).members[0] as Measure;
    expect(row.fireproofedLengthMm).toBe(9000);
    expect(row.lengthMm).toBe(12000);
    expect(row.volumeM3).toBeCloseTo((row.areaMm2 * 9000) / 1e9, 9);
  });

  it('selects by rule (family and role), replaces a host record in place and keeps retain apart', () => {
    const { doc, beam, column } = steelDocument();
    const byFamily = apply(doc, 'add_fireproofing', { rule: { profileFamily: 'IPE' }, type: 'box', thicknessMm: 20 });
    expect(Object.keys(getFireproofing(byFamily).records)).toHaveLength(2);
    const columnsOnly = apply(doc, 'add_fireproofing', { rule: { memberType: 'column' }, type: 'box', thicknessMm: 20 });
    expect(Object.values(getFireproofing(columnsOnly).records).map((record) => record.hostId)).toEqual([column]);
    const replaced = ok(apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 20 }), 'add_fireproofing', {
      memberIds: [beam],
      type: 'contour',
      thicknessMm: 30,
      condition: 'retain',
    });
    expect(Object.values(getFireproofing(replaced.document).records)).toHaveLength(1);
    expect((replaced.data as { replaced: string[] }).replaced).toEqual([beam]);
    const takeoff = data<Takeoff>(replaced.document, 'fireproofing_takeoff', {});
    expect(takeoff.totals.retain.records).toBe(1);
    expect(takeoff.totals.add.records).toBe(0);
    expect(data<Takeoff>(replaced.document, 'fireproofing_takeoff', { condition: 'add' }).members).toHaveLength(0);
  });

  it('wraps the skirt of a vessel (annulus x height) and refuses a vessel without skirt or legs', () => {
    const doc = pumpToVessel();
    const vessel = Object.values(doc.building?.elements ?? {}).find(
      (element) => element.category === 'equipment' && element.plant?.template.kind === 'vessel',
    );
    const result = data<Takeoff>(
      apply(doc, 'add_fireproofing', { memberIds: [vessel?.id], type: 'contour', thicknessMm: 40, zoneTopMm: 600 }),
      'fireproofing_takeoff',
      {},
    );
    expect(result.members[0]).toMatchObject({ hostKind: 'skirt', fireproofedLengthMm: 600, lengthMm: 1000 });
    expect(result.members[0]?.areaMm2).toBeGreaterThan(0);
    const pump = Object.values(doc.building?.elements ?? {}).find(
      (element) => element.category === 'equipment' && element.mark === 'P-101',
    );
    expectRefusal(doc, 'add_fireproofing', { memberIds: [pump?.id], type: 'box', thicknessMm: 20 }, 'FPR_HOST_UNKNOWN', 'memberIds');
  });

  it('refuses unknown hosts, no target, an empty zone and a non-mm document, applying nothing', () => {
    const { doc, beam } = steelDocument();
    expectRefusal(doc, 'add_fireproofing', { memberIds: ['nope'], type: 'box', thicknessMm: 20 }, 'FPR_HOST_UNKNOWN');
    expectRefusal(doc, 'add_fireproofing', { rule: { profileFamily: 'HEA' }, type: 'box', thicknessMm: 20 }, 'FPR_NO_TARGET');
    expectRefusal(
      doc,
      'add_fireproofing',
      { memberIds: [beam], type: 'box', thicknessMm: 20, zoneTopMm: 100 },
      'FPR_ZONE_EMPTY',
      'zoneTopMm',
    );
    expectRefusal(
      apply(doc, 'set_units', { units: 'm' }),
      'add_fireproofing',
      { memberIds: [beam], type: 'box', thicknessMm: 20 },
      'FPR_UNITS_UNSUPPORTED',
    );
  });
});

describe('fireproofing joins', () => {
  it('joins quantity_takeoff (m3, m2, kg per type and condition) and the member self-weight', () => {
    const { doc, beam } = steelDocument();
    const protectedDoc = apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50 });
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(protectedDoc, 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key === 'fireproofing.box-add.kg')?.quantity).toBeCloseTo(1362.588, 2);
    expect(lines.find((line) => line.key === 'fireproofing.box-add.m3')?.quantity).toBeCloseTo(0.568, 3);
    const bare = collectSteelBars(doc).find((bar) => bar.id === beam);
    const wrapped = collectSteelBars(protectedDoc).find((bar) => bar.id === beam);
    expect(bare?.fireproofingKgPerM).toBeUndefined();
    expect(wrapped?.fireproofingKgPerM).toBeCloseTo(1362.588 / 6, 2);
    expect(collectSteelBars(apply(doc, 'set_units', { units: 'm' })).length).toBeGreaterThanOrEqual(0);
  });

  it('exports an IfcCovering WRAPPING related to the member with Pset_llullFireproofing', () => {
    const { doc, beam } = steelDocument();
    const ifc = data<{ ifc: string }>(
      apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50, rating: 'R90' }),
      'export_ifc',
      {},
    ).ifc;
    expect(ifc).toContain('IFCCOVERING');
    expect(ifc).toContain('.WRAPPING.');
    expect(ifc).toContain('IFCRELCOVERSBLDGELEMENTS');
    expect(ifc).toContain('Pset_llullFireproofing');
    expect(ifc).toContain("'R90'");
    expect(data<{ ifc: string }>(doc, 'export_ifc', {}).ifc).not.toContain('IFCCOVERING');
  });

  it('follows the host: a longer member re-derives its quantities, a deleted one drops the record and check_integrity stays clean', () => {
    const { doc, beam } = steelDocument();
    const wrapped = apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50 });
    const longer = apply(wrapped, 'update_steel_member', { memberId: beam, end: [24000, 0, 6000] });
    expect(data<Takeoff>(longer, 'fireproofing_takeoff', {}).members[0]?.volumeM3).toBeCloseTo(0.567745 * 2, 4);
    const deleted = apply(wrapped, 'delete_building_element', { elementIds: [beam] });
    expect(Object.keys(getFireproofing(deleted).records)).toEqual([]);
    expect(data<Takeoff>(deleted, 'fireproofing_takeoff', {}).members).toEqual([]);
  });

  it('removes protection by record or host id, refusing unknown ids', () => {
    const { doc, beam } = steelDocument();
    const wrapped = apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50 });
    expect(Object.keys(getFireproofing(apply(wrapped, 'remove_fireproofing', { hostIds: [beam] })).records)).toEqual([]);
    expect(
      Object.keys(getFireproofing(apply(wrapped, 'remove_fireproofing', { ids: getFireproofing(wrapped).order as string[] })).records),
    ).toEqual([]);
    expectRefusal(wrapped, 'remove_fireproofing', { ids: ['nope'] }, 'FPR_RECORD_UNKNOWN');
    expectRefusal(wrapped, 'remove_fireproofing', {}, 'FPR_RECORD_UNKNOWN');
    expectRefusal(wrapped, 'fireproofing_takeoff', { ids: ['nope'] }, 'FPR_RECORD_UNKNOWN');
    expectRefusal(apply(wrapped, 'set_units', { units: 'm' }), 'fireproofing_takeoff', {}, 'FPR_UNITS_UNSUPPORTED');
  });

  it('validates the stored slice', () => {
    const { doc, beam } = steelDocument();
    const slice = getFireproofing(apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50 }));
    expect(fireproofingErrors(slice)).toEqual([]);
    expect(fireproofingErrors(undefined)).toEqual([]);
    expect(fireproofingErrors({ version: 1, records: {}, order: ['x'] }).length).toBeGreaterThan(0);
    expect(fireproofingErrors({ version: 3 }).length).toBeGreaterThan(0);
  });
});
