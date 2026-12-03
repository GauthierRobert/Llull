/** Reference import, per-tag correlation, instruments and update from reference (S3P-ELE-07, S3P-INT-08). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { parseReferenceCsv } from '@aec/systems/electrical/reference/parseReference';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { cableParams, equipmentDoc, trayDoc } from './fixtures';

interface Rows {
  rows: Array<{ kind: string; tag: string; status: string; fields: Array<{ field: string; model: string | null; reference: string }> }>;
  counts: Record<string, number>;
}

const CABLES = 'Cable Tag,From,To,Type,OD,Class\nC-1,MCC-1,PM-101,XLPE 3x95,30,lv_power\nC-2,MCC-1,PM-101,XLPE,20,lv_power\n';
const INSTRUMENTS =
  'Instrument Tag;Loop;Type;Signal;Equipment\nPT-1;L-1;pressure transmitter;4-20 mA;PM-101\nPT-2;L-2;level;4-20 mA;PM-101\n';

const withCable = (): CadDocument => apply(equipmentDoc(), 'import_cable_list', { rows: [cableParams('C-1'), cableParams('C-3')] });
const withReference = (): CadDocument =>
  apply(withCable(), 'import_electrical_reference', { kind: 'cables', csv: CABLES, source: 'SE export' });

describe('reference data and correlation', () => {
  it('imports a cable schedule export and reports matched, mismatch, missing in model and in reference', () => {
    const imported = execute(withCable(), 'import_electrical_reference', { kind: 'cables', csv: CABLES, source: 'SE export' });
    expect(imported.data).toEqual({ kind: 'cables', rows: 2 });
    expect(imported.affected).toEqual([]);
    const { rows, counts } = data<Rows>(withReference(), 'correlate_electrical', { kind: 'cables' });
    expect(counts).toEqual({ matched: 0, mismatch: 1, missing_in_model: 1, missing_in_reference: 1 });
    const mismatch = rows.find((row) => row.tag === 'C-1');
    expect(mismatch?.status).toBe('mismatch');
    expect(mismatch?.fields).toEqual([{ field: 'type', model: null, reference: 'XLPE 3x95' }]);
    expect(rows.find((row) => row.tag === 'C-2')?.status).toBe('missing_in_model');
    expect(rows.find((row) => row.tag === 'C-3')?.status).toBe('missing_in_reference');
  });

  it('correlates instruments (semicolon CSV) with model instruments located on equipment and joined to cable ends', () => {
    let doc = withCable();
    doc = apply(doc, 'import_instruments', {
      rows: [
        { tag: 'PT-1', loop: 'L-1', type: 'pressure transmitter', signal: '4-20 mA', equipment: 'PM-101', cable: 'C-1', side: 'to' },
        { tag: 'PT-3', equipment: 'MCC-1' },
      ],
    });
    doc = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: INSTRUMENTS });
    const { rows, counts } = data<Rows>(doc, 'correlate_electrical', { kind: 'instruments' });
    expect(counts).toEqual({ matched: 1, mismatch: 0, missing_in_model: 1, missing_in_reference: 1 });
    expect(rows.map((row) => `${row.tag}:${row.status}`)).toEqual(['PT-1:matched', 'PT-2:missing_in_model', 'PT-3:missing_in_reference']);
    expect(electricalErrors(getElectrical(doc))).toEqual([]);
  });

  it('imports instruments from CSV, by id references that survive an equipment rename, atomically', () => {
    const csv = 'tag,loop,equipment,cable,side\nPT-1,L-1,PM-101,C-1,to\n';
    const doc = apply(withCable(), 'import_instruments', { csv });
    const slice = getElectrical(doc);
    const [instrument] = Object.values(slice.instruments ?? {});
    expect(instrument?.cableId).toBe(slice.cableOrder[0]);
    expect(instrument?.equipmentId).toBeDefined();
    const base = withCable();
    const before = JSON.stringify(base);
    execute(base, 'import_instruments', { csv });
    expect(JSON.stringify(base)).toBe(before);
    expectRefusal(base, 'import_instruments', { rows: [{ tag: 'A' }, { tag: 'B', equipment: 'NOPE' }] }, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(base, 'import_instruments', { rows: [{ tag: 'A', cable: 'C-1' }] }, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(
      base,
      'import_instruments',
      { rows: [{ tag: 'A', cable: 'C-1', side: 'to', equipment: 'MCC-1' }] },
      'ELC_INSTRUMENT_INVALID',
    );
    expectRefusal(base, 'import_instruments', { rows: [{ tag: 'A', line: 'L-9' }] }, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(base, 'import_instruments', { rows: [{ tag: 'A', cable: 'ZZ', side: 'to' }] }, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(base, 'import_instruments', {}, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(base, 'import_instruments', { csv: 'a,b\n1,2\n' }, 'ELC_INSTRUMENT_INVALID');
    expectRefusal(doc, 'import_instruments', { rows: [{ tag: 'PT-1' }] }, 'ELC_INSTRUMENT_DUPLICATE');
    expectRefusal(doc, 'import_instruments', { rows: [{ tag: 'Q' }, { tag: 'Q' }] }, 'ELC_INSTRUMENT_DUPLICATE');
  });

  it('refuses unreadable references and correlation without reference rows', () => {
    const doc = withCable();
    expectRefusal(doc, 'correlate_electrical', {}, 'ELC_REFERENCE_MISSING');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: 'a,b\n1,2\n' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,type\nC-1,a\nC-1,b\n' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,type\n,a\n' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,type\n' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,od,odMm\nC-1,1,1\n' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: '"x' }, 'ELC_REFERENCE_INVALID');
    expectRefusal(doc, 'import_electrical_reference', { kind: 'cables', csv: '' }, 'ELC_REFERENCE_INVALID');
    expect(parseReferenceCsv('tag,x\nA,1\n\n', 'cables')).toMatchObject({ ok: true });
  });
});

describe('update_from_electrical_reference', () => {
  it('applies the chosen fields, clears the mismatch and drops the stored route of a re-ended cable', () => {
    const doc = withReference();
    const result = execute(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['type'] });
    expect(result.data).toEqual({ applied: [{ tag: 'C-1', fields: ['type'] }], skipped: [] });
    expect(result.affected).toHaveLength(1);
    expect(data<Rows>(result.document, 'correlate_electrical', { kind: 'cables' }).counts.mismatch).toBe(0);
    expect(Object.values(getElectrical(result.document).cables)[0]?.type).toBe('XLPE 3x95');
    expect(JSON.stringify(doc)).toContain('"C-1"');
  });

  it('moves a cable end to the reference equipment, clears its route and its markers, skips invalid values', () => {
    let doc = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-1')] });
    doc = apply(apply(doc, 'route_cables', { all: true }), 'place_cable_markers', { all: true });
    doc = apply(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,from,to,od\nC-1,PM-101,GHOST,31\n' });
    const result = execute(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['from', 'to', 'odMm'] });
    expect(result.data).toMatchObject({ applied: [{ tag: 'C-1', fields: ['from', 'odMm'] }], skipped: [{ tag: 'C-1', field: 'to' }] });
    const slice = getElectrical(result.document);
    expect(slice.paths).toEqual({});
    expect(slice.markerOrder).toEqual([]);
    expect(Object.values(slice.cables)[0]?.from.equipment).toBe('PM-101');
    expect(result.summary).toContain('route');
  });

  it('updates instruments and restricts to tags; unknown fields and missing reference refuse; nothing to do is a no-op', () => {
    let doc = apply(withCable(), 'import_instruments', {
      rows: [{ tag: 'PT-1', loop: 'X', equipment: 'PM-101', cable: 'C-1', side: 'to' }],
    });
    doc = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,loop,equipment,cable\nPT-1,L-1,PM-101,C-3\n' });
    const only = execute(doc, 'update_from_electrical_reference', { kind: 'instruments', fields: ['loop'], tags: ['NOPE'] });
    expect(only.affected).toEqual([]);
    const result = execute(doc, 'update_from_electrical_reference', { kind: 'instruments', fields: ['loop', 'equipment', 'cable'] });
    expect(result.data).toEqual({ applied: [{ tag: 'PT-1', fields: ['loop', 'cable'] }], skipped: [] });
    expect(data<Rows>(result.document, 'correlate_electrical', { kind: 'instruments' }).counts.matched).toBe(1);
    const ghost = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,equipment\nPT-1,GHOST\n' });
    expect(execute(ghost, 'update_from_electrical_reference', { kind: 'instruments', fields: ['equipment'] }).data).toMatchObject({
      skipped: [{ field: 'equipment' }],
    });
    expectRefusal(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['loop'] }, 'ELC_REFERENCE_INVALID');
    expectRefusal(withCable(), 'update_from_electrical_reference', { kind: 'cables', fields: ['type'] }, 'ELC_REFERENCE_MISSING');
    const before = JSON.stringify(doc);
    execute(doc, 'update_from_electrical_reference', { kind: 'instruments', fields: ['loop'] });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('never writes a state import_instruments refuses: skips a cable end that leaves the instrument equipment; a drifted state is a check_electrical finding, not a load refusal', () => {
    let doc = apply(withCable(), 'import_instruments', { rows: [{ tag: 'PT-1', equipment: 'PM-101', cable: 'C-1', side: 'to' }] });
    doc = apply(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,to\nC-1,MCC-1\n' });
    const ends = execute(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['to'] });
    expect(ends.data).toMatchObject({ applied: [], skipped: [{ tag: 'C-1', field: 'to', reason: expect.stringContaining('PT-1') }] });
    expect(ends.document).toBe(doc);
    const slice = getElectrical(doc);
    const cableId = Object.keys(slice.cables)[0] as string;
    const bad = {
      ...doc,
      systems: {
        ...doc.systems,
        electrical: { ...slice, cables: { ...slice.cables, [cableId]: { ...slice.cables[cableId], to: { equipment: 'MCC-1' } } } },
      },
    } as unknown as CadDocument;
    expect(electricalErrors(getElectrical(bad))).toEqual([]);
    const finding = data<{ findings: Array<{ code: string }> }>(bad, 'check_electrical', {}).findings.find(
      (entry) => entry.code === 'ELC_INSTRUMENT_END',
    );
    expect(finding).toBeDefined();
    expect(
      data<{ findings: Array<{ code: string }> }>(doc, 'check_electrical', {}).findings.some(
        (entry) => entry.code === 'ELC_INSTRUMENT_END',
      ),
    ).toBe(false);
    const twice = {
      ...slice,
      reference: {
        source: '',
        instruments: [],
        cables: [
          { tag: 'A', attributes: {} },
          { tag: 'A', attributes: {} },
        ],
      },
    };
    expect(electricalErrors(twice).join()).toContain('appears twice');
  });

  it('checks every instrument on a cable end, and documents survive a tag swap and a rename followed by re-adding the old mark', () => {
    let doc = apply(withCable(), 'import_cable_list', { rows: [{ ...cableParams('C-9'), to: [20000, 15000, 1000] }] });
    doc = apply(doc, 'import_instruments', {
      rows: [
        { tag: 'PT-A', equipment: 'PM-101', cable: 'C-9', side: 'to' },
        { tag: 'PT-B', equipment: 'MCC-1', cable: 'C-9', side: 'to' },
      ],
    });
    doc = apply(doc, 'import_electrical_reference', { kind: 'cables', csv: 'tag,to\nC-9,PM-101\n' });
    const blocked = execute(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['to'] });
    expect(blocked.data).toMatchObject({ applied: [], skipped: [{ tag: 'C-9', field: 'to', reason: expect.stringContaining('PT-B') }] });
    const base = apply(withCable(), 'import_instruments', { rows: [{ tag: 'PT-1', equipment: 'PM-101', cable: 'C-1', side: 'to' }] });
    const swapped = apply(base, 'rename_equipment_tag', {
      renames: [
        { equipment: 'PM-101', tag: 'MCC-1' },
        { equipment: 'MCC-1', tag: 'PM-101' },
      ],
    });
    expect(() => deserializeDocument(serializeDocument(swapped))).not.toThrow();
    expect(data<{ findings: Array<{ code: string }> }>(swapped, 'check_electrical', {}).findings.map((entry) => entry.code)).toContain(
      'ELC_INSTRUMENT_END',
    );
    const renamed = apply(base, 'rename_equipment_tag', { renames: [{ equipment: 'PM-101', tag: 'PM-101A' }] });
    const readded = apply(renamed, 'add_equipment', {
      name: 'New',
      mark: 'PM-101',
      location: [5000, 5000],
      size: [500, 500, 500],
      weight: 10,
    });
    expect(() => deserializeDocument(serializeDocument(readded))).not.toThrow();
  });
});
