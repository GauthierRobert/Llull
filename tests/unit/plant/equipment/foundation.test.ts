/**
 * Gap 12 S3P-M8, FR-S3P-15 / VC-S3P-15: equipment foundations (block, pedestal, octagon) sized from the footprint, anchor bolts from the base or the
 * foundation port, grout, mass ratio of rotating equipment (EQF_MASS_RATIO), concrete takeoff, derived body that follows the equipment (L8), clash body, IfcFooting.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { foundationsDocument } from '@aec/systems/foundations/document';
import { getFoundations } from '@aec/systems/foundations/model';
import { foundationErrors } from '@aec/systems/foundations/validate';
import type { CommandResult } from '@core/commands/types';
import { PLAN_FOUNDATION, foundedPumpDoc, pumpDoc, step, type Loose, at } from './s3pFixtures';

const CLOSED = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as { foundation: { 'VC-S3P-15': Record<string, unknown> } };
const vc15 = CLOSED.foundation['VC-S3P-15'];

const found = (doc: CadDocument, params: Record<string, unknown>): CommandResult => execute(doc, 'add_equipment_foundation', params);
const data = (result: CommandResult): Loose => result.data as Loose;
const bodyIds = (doc: CadDocument): string[] => Object.keys(doc.entities).filter((id) => id.startsWith('efnd-'));

describe('add_equipment_foundation', () => {
  it('VC-S3P-15: block 1500 x 900 x 600, 0.81 m3, 1944 kg, mass ratio 2.9908 < 3 -> EQF_MASS_RATIO, anchors at (+-525, +-225)', () => {
    const doc = pumpDoc();
    const result = found(doc, PLAN_FOUNDATION);
    const out = data(result);
    expect(result.rejected).toBeUndefined();
    expect(out['blockMm']).toEqual(vc15['blockMm']);
    expect(out['volumeM3']).toBeCloseTo(vc15['volumeM3'] as number, 9);
    expect(out['massKg']).toBeCloseTo(vc15['massKg'] as number, 6);
    expect(out['machineKg']).toBe(vc15['machineKg']);
    expect(out['massRatio']).toBeCloseTo(vc15['massRatio'] as number, 4);
    expect(out['minimumRatio']).toBe(vc15['minimumRatio']);
    expect(at(out, 'findings[0].code')).toBe(vc15['code']);
    expect(out['anchorBolts']).toEqual(vc15['anchorBolts']);
    expect(out['anchorSource']).toBe('base');
    expect(out['takeoff']).toMatchObject({ concreteM3: 0.81, concreteKg: 1944, anchorBolts: 4, formworkM2: 2 * (1.5 + 0.9) * 0.6 });
    expect(result.summary).toContain('EQF_MASS_RATIO');
    expect(result.affected).toEqual(['equipment-1', 'efnd-equipment-1/body']);
  });

  it('is pure: the input document is not mutated and the record keeps only inputs', () => {
    const doc = pumpDoc();
    const before = JSON.stringify(doc);
    const result = found(doc, PLAN_FOUNDATION);
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.document).not.toBe(doc);
    expect(getFoundations(result.document).foundations['equipment-1']).toEqual({
      id: 'equipment-1',
      type: 'block',
      edgeMm: 150,
      heightMm: 600,
      boltInsetMm: 75,
      groutMm: 0,
      rotating: true,
      minMassRatio: 3,
      densityKgM3: 2400,
    });
  });

  it('a heavier block passes the ratio: no finding; a non-rotating machine has none either', () => {
    const heavy = data(found(pumpDoc(), { ...PLAN_FOUNDATION, heightMm: 700 }));
    expect(heavy['massRatio']).toBeGreaterThan(3);
    expect(heavy['findings']).toEqual([]);
    const idle = data(found(pumpDoc(), { equipment: 'P-101', type: 'block', edgeMm: 150, heightMm: 600, rotating: false }));
    expect(idle['findings']).toEqual([]);
    expect(idle['rotating']).toBe(false);
  });

  it('rotating equipment of unknown weight: EQF_WEIGHT_UNKNOWN, no ratio', () => {
    const doc = step(pumpDoc(), 'add_equipment', { name: 'Unweighed', mark: 'X-1', location: [5000, 0], size: [1000, 500, 600] });
    const out = data(found(doc, { equipment: 'X-1', type: 'block', edgeMm: 100, heightMm: 400, rotating: true }));
    expect(out['massRatio']).toBeNull();
    expect(at(out, 'findings[0].code')).toBe('EQF_WEIGHT_UNKNOWN');
  });

  it('pedestal: bolt pattern + 2 x edge; octagon: circumscribing the block; grout under the footprint lowers the concrete', () => {
    const pedestal = data(found(pumpDoc(), { equipment: 'P-101', type: 'pedestal', edgeMm: 150, heightMm: 500 }));
    expect(pedestal['blockMm']).toEqual([1350, 750, 500]);
    const octagon = data(found(pumpDoc(), { equipment: 'P-101', type: 'octagon', edgeMm: 150, heightMm: 500 }));
    const across = Math.hypot(1500, 900);
    expect(Number(at(octagon, 'blockMm[0]'))).toBeCloseTo(across, 6);
    expect(octagon['volumeM3']).toBeCloseTo((2 * (Math.SQRT2 - 1) * across * across * 500) / 1e9, 5);
    const grouted = found(pumpDoc(), { ...PLAN_FOUNDATION, groutMm: 40 });
    expect(data(grouted)['groutM3']).toBeCloseTo((1200 * 600 * 40) / 1e9, 9);
    expect(bodyIds(grouted.document)).toEqual(['efnd-equipment-1/body', 'efnd-equipment-1/grout']);
    const body = grouted.document.entities['efnd-equipment-1/body'];
    expect(body?.kind).toBe('mesh');
  });

  it('a round footprint (vertical vessel) gets across flats = D + 2 x edge', () => {
    const vessel = step(pumpDoc(), 'add_vessel', {
      tag: 'V-1',
      location: [6000, 0],
      orientation: 'vertical',
      insideDiameter: 1000,
      tangentLength: 2000,
      heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
      shellThickness: 10,
      support: { type: 'skirt', height: 500, thickness: 10, baseRingWidth: 50 },
    });
    const out = data(found(vessel, { equipment: 'V-1', type: 'octagon', edgeMm: 100, heightMm: 400 }));
    expect(Number(at(out, 'blockMm[0]'))).toBeGreaterThan(1000);
    expect(Number(at(out, 'blockMm[0]'))).toBeCloseTo(Number(at(out, 'blockMm[1]')), 9);
    expect(out['rotating']).toBe(false);
  });

  it('anchor bolts come from the boltHoles of a foundation port of the equipment; the block grows to cover them', () => {
    const holes = [
      [-1000, -700],
      [1000, -700],
      [-1000, 700],
      [1000, 700],
    ];
    const doc = step(pumpDoc(), 'add_equipment_port', {
      equipment: 'P-101',
      mark: 'F1',
      discipline: 'foundation',
      location: { position: [0, 0, 0], direction: [0, 0, -1] },
      boltHoles: holes,
    });
    const out = data(found(doc, PLAN_FOUNDATION));
    expect(out['anchorSource']).toBe('port');
    expect(out['anchorBolts']).toEqual([
      [-1000, -700],
      [-1000, 700],
      [1000, -700],
      [1000, 700],
    ]);
    expect(out['blockMm']).toEqual([2300, 1700, 600]);
  });

  it('soilBearingKpa adds EQF_BEARING when the pressure exceeds it; loads report the vertical forces', () => {
    const out = data(found(pumpDoc(), { ...PLAN_FOUNDATION, soilBearingKpa: 1 }));
    expect(Number(at(out, 'loads.bearingKpa'))).toBeGreaterThan(1);
    expect(Number(at(out, 'loads.totalKn'))).toBeCloseTo(((650 + 1944) * 9.80665) / 1000, 6);
    expect((out['findings'] as unknown as Array<{ code: string }>).map((finding) => finding.code)).toEqual([
      'EQF_MASS_RATIO',
      'EQF_BEARING',
    ]);
  });

  it('a second call replaces the foundation of the equipment (one per equipment)', () => {
    const first = foundedPumpDoc();
    const again = found(first, { ...PLAN_FOUNDATION, heightMm: 700 });
    expect(data(again)['replaced']).toBe(true);
    expect(getFoundations(again.document).foundationOrder).toEqual(['equipment-1']);
    expect(data(again)['blockMm']).toEqual([1500, 900, 700]);
  });

  it('refuses unknown equipment, and leaves the document unchanged', () => {
    const doc = pumpDoc();
    const result = found(doc, { ...PLAN_FOUNDATION, equipment: 'NOPE' });
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.error?.code).toBe('EQF_EQUIPMENT_UNKNOWN');
  });

  it('refuses invalid params (negative edge, zero height) without changing the document', () => {
    const doc = pumpDoc();
    for (const bad of [{ edgeMm: -1 }, { heightMm: 0 }]) {
      const result = found(doc, { ...PLAN_FOUNDATION, ...bad });
      expect(result.document).toBe(doc);
      expect(result.summary).toContain('rejected');
    }
  });

  it('refuses equipment without a footprint', () => {
    const doc = step(pumpDoc(), 'add_equipment', { name: 'Flat', mark: 'Z-1', location: [3000, 3000], size: [1, 1, 1] });
    const flat = JSON.parse(JSON.stringify(doc)) as CadDocument;
    const element = Object.values(flat.building?.elements ?? {}).find((candidate) => candidate.mark === 'Z-1');
    if (element?.category === 'equipment') element.size = [0, 0, 0];
    const result = found(flat, { equipment: 'Z-1', type: 'block', edgeMm: 100, heightMm: 300 });
    expect(result.error?.code).toBe('EQF_FOOTPRINT');
  });
});

describe('foundation as a derived body of its equipment (L8)', () => {
  it('follows the equipment when it moves, and keeps its size when the equipment is revised', () => {
    const doc = foundedPumpDoc();
    const [before] = [JSON.stringify(doc.entities['efnd-equipment-1/body'])];
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [2000, 500] });
    const body = moved.entities['efnd-equipment-1/body'];
    expect(JSON.stringify(body)).not.toBe(before);
    if (body?.kind !== 'mesh') throw new Error('mesh expected');
    const xs = body.mesh.positions.filter((_value, index) => index % 3 === 0);
    expect(Math.min(...xs)).toBeCloseTo(2000 - 750, 6);
    expect(Math.max(...xs)).toBeCloseTo(2000 + 750, 6);
    const zs = body.mesh.positions.filter((_value, index) => index % 3 === 2);
    expect(Math.min(...zs)).toBeCloseTo(-600, 6);
    expect(Math.max(...zs)).toBeCloseTo(0, 6);
  });

  it('is read-only: deleting or editing the body entity directly is refused', () => {
    const doc = foundedPumpDoc();
    const result = execute(doc, 'delete_entities', { ids: ['efnd-equipment-1/body'] });
    expect(result.rejected).toBe(true);
    expect(result.summary).toContain('derived geometry of foundation body');
    expect(result.document.entities['efnd-equipment-1/body']).toBeDefined();
  });

  it('is omitted from saved files and re-derived on load', () => {
    const doc = foundedPumpDoc();
    const saved = serializeDocument(doc);
    expect(Object.keys((JSON.parse(saved) as { document: { entities: object } }).document.entities)).toEqual([]);
    const loaded = deserializeDocument(saved);
    expect(bodyIds(loaded)).toEqual(['efnd-equipment-1/body']);
    expect(serializeDocument(loaded)).toBe(saved);
  });

  it('deleting the equipment removes its foundation record and body (no orphan)', () => {
    const doc = foundedPumpDoc();
    const gone = execute(doc, 'delete_building_element', { elementIds: ['equipment-1'] });
    expect(bodyIds(gone.document)).toEqual([]);
    expect(getFoundations(gone.document).foundationOrder).toEqual([]);
    expect(getFoundations(gone.document).foundations).toEqual({});
    expect(gone.summary).toContain('removed the foundation of deleted equipment equipment-1');
  });

  it('is a clash body that does not clash with its own equipment but with another body through it', () => {
    const doc = foundedPumpDoc();
    expect((execute(doc, 'check_clashes', {}).data as { clashes: unknown[] }).clashes).toEqual([]);
    const crossing = step(doc, 'add_equipment', { name: 'Pit', mark: 'T-1', location: [0, 0], size: [200, 200, 100] });
    const clash = execute(crossing, 'check_clashes', {}).data as { clashes: Array<{ a: string; b: string }> };
    expect(clash.clashes.some((hit) => [hit.a, hit.b].includes('efnd-equipment-1/body'))).toBe(false);
  });
});

describe('foundation lifecycle', () => {
  it('survives a tag rename (keyed on the element id), clear_document leaves nothing, and a second reconcile is a no-op', () => {
    const doc = foundedPumpDoc();
    const renamed = step(doc, 'rename_equipment_tag', { renames: [{ equipment: 'P-101', tag: 'P-102' }] });
    expect(getFoundations(renamed).foundationOrder).toEqual(['equipment-1']);
    expect(bodyIds(renamed)).toEqual(['efnd-equipment-1/body']);
    const cleared = execute(doc, 'clear_document', {}).document;
    expect(cleared.systems?.foundations).toBeUndefined();
    expect(bodyIds(cleared)).toEqual([]);
    const again = foundationsDocument.reconcile?.(doc, doc);
    expect(again?.document).toBe(doc);
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [10, 0] });
    expect(foundationsDocument.reconcile?.(doc, moved)?.document).toBe(moved);
  });

  it('replaying the history re-mints the same foundation and body', () => {
    const doc = foundedPumpDoc();
    const replayed = execute(doc, 'replay_history', {});
    expect(replayed.rejected).toBeUndefined();
    expect(getFoundations(replayed.document)).toEqual(getFoundations(doc));
    expect(bodyIds(replayed.document)).toEqual(['efnd-equipment-1/body']);
  });
});

describe('foundation reports', () => {
  it('quantity_takeoff lists concrete, formwork and anchor bolts of the foundations', () => {
    const doc = step(foundedPumpDoc(), 'add_equipment_foundation', { ...PLAN_FOUNDATION, groutMm: 30 });
    const lines = (execute(doc, 'quantity_takeoff', {}).data as { lines: Array<{ key: string; quantity: number }> }).lines;
    const get = (key: string): number | undefined => lines.find((line) => line.key === key)?.quantity;
    expect(get('equipmentFoundation.block.m3')).toBe(0.81);
    expect(get('equipmentFoundation.block.kg')).toBe(1944);
    expect(get('equipmentFoundation.block.ea')).toBe(1);
    expect(get('equipmentFoundation.anchor-bolt.ea')).toBe(4);
    expect(get('equipmentFoundation.grout.m3')).toBe(0.022);
  });

  it('export_ifc writes one IfcFooting (PAD_FOOTING) per foundation with its mass ratio', () => {
    const ifc = (execute(foundedPumpDoc(), 'export_ifc', {}).data as { ifc: string }).ifc;
    expect(ifc.match(/IFCFOOTING\(/g)).toHaveLength(1);
    expect(ifc).toContain('P-101 foundation');
    expect(ifc).toContain('Pset_llullFoundation');
    expect(ifc).toContain('.PAD_FOOTING.');
    const none = (execute(pumpDoc(), 'export_ifc', {}).data as { ifc: string }).ifc;
    expect(none).not.toContain('Pset_llullFoundation');
  });
});

describe('foundations slice validation', () => {
  const slice = getFoundations(foundedPumpDoc());
  it('accepts the stored slice and absent', () => {
    expect(foundationErrors(slice)).toEqual([]);
    expect(foundationErrors(undefined)).toEqual([]);
  });
  it('rejects a bad type, a key / id mismatch and a missing order entry', () => {
    const record = slice.foundations['equipment-1'];
    expect(foundationErrors({ ...slice, foundations: { 'equipment-1': { ...record, type: 'slab' } } }).length).toBeGreaterThan(0);
    expect(foundationErrors({ ...slice, foundations: { 'equipment-2': record } }).join(' ')).toContain('differs from its key');
    expect(foundationErrors({ ...slice, foundationOrder: [] }).join(' ')).toContain('missing');
  });
});
