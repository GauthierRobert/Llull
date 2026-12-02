/** S3P-M3: import_cable_list (rows, csv, one-row = retired add_cable) and route_cables over the containment graph (VC-S3P-09, determinism, drops, partitions, broken paths). */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { migrateRetiredCalls } from '@core/commands/persistence/retiredCommands';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';
import { LADDER_SPEC, cableParams, check, equipmentDoc, routedDoc, trayDoc, withSpec } from './fixtures';

const forms = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as { raceway: Record<string, Record<string, unknown>> };

interface RouteData {
  cables: Array<{
    id: string;
    tag: string;
    routedLengthMm: number;
    startDropMm: number;
    endDropMm: number;
    runs: string[];
    edgeIds: string[];
  }>;
  failures: Array<{ tag: string; code: string; reason: string }>;
}
const routeData = (doc: CadDocument, params: unknown = { all: true }): RouteData => data<RouteData>(doc, 'route_cables', params);

describe('import_cable_list: one row (the retired add_cable)', () => {
  const one = (doc: CadDocument, row: Record<string, unknown>): CadDocument => apply(doc, 'import_cable_list', { rows: [row] });

  it('stores the cable with its data and resolves ends at once (equipment tag, point or both)', () => {
    const doc = one(equipmentDoc(), cableParams('C-101'));
    const cable = Object.values(getElectrical(doc).cables)[0]!;
    expect(cable).toMatchObject({
      tag: 'C-101',
      odMm: 30,
      bendFactor: 12,
      segregation: 'lv_power',
      from: { equipment: 'MCC-1', point: [0, 0, 500] },
    });
    const point = one(doc, { ...cableParams('C-102'), from: [1, 2, 3], to: 'PM-101', kgPerM: 1.2, type: 'XLPE' });
    expect(getElectrical(point).cableOrder).toHaveLength(2);
  });

  it('refuses missing data without defaulting (ELC_CABLE_DATA_MISSING), unknown ends and duplicate tags', () => {
    const doc = equipmentDoc();
    const refuse = (row: Record<string, unknown>, code: string): void => {
      expectRefusal(doc, 'import_cable_list', { rows: [row] }, code, 'rows.0');
    };
    refuse({ ...cableParams('C-1'), odMm: undefined }, 'ELC_CABLE_DATA_MISSING');
    refuse({ ...cableParams('C-1'), bendFactor: undefined }, 'ELC_CABLE_DATA_MISSING');
    refuse({ ...cableParams('C-1'), segregation: undefined }, 'ELC_CABLE_DATA_MISSING');
    refuse({ ...cableParams('C-1'), kgPerM: -1 }, 'ELC_CABLE_DATA_MISSING');
    refuse({ ...cableParams(' ') }, 'ELC_CABLE_DATA_MISSING');
    refuse({ ...cableParams('C-1'), from: 'NOPE-1' }, 'ELC_CABLE_END_UNKNOWN');
    refuse({ ...cableParams('C-1'), to: undefined }, 'ELC_CABLE_END_UNKNOWN');
    refuse({ ...cableParams('C-1'), to: { equipment: 'PM-101', point: [1, 2] } }, 'ELC_CABLE_END_UNKNOWN');
    expectRefusal(one(doc, cableParams('C-1')), 'import_cable_list', { rows: [cableParams('C-1')] }, 'ELC_CABLE_DUPLICATE', 'rows.0.tag');
  });

  it('validates each row field against the typed row schema (no tag, wrong segregation class, a non-object row)', () => {
    const doc = equipmentDoc();
    for (const row of [{ ...cableParams('C-1'), tag: undefined }, { ...cableParams('C-1'), segregation: 'mains' }, 7]) {
      const result = execute(doc, 'import_cable_list', { rows: [row] });
      expect(result.rejected).toBe(true);
      expect(result.document).toBe(doc);
      expect(result.summary).toContain('import_cable_list rejected: invalid params — rows.0');
    }
  });

  it('runs a recorded add_cable call (saved history or plan) as a one-row import with the same cable', () => {
    expect(migrateRetiredCalls({ command: 'add_cable', params: cableParams('C-1') })).toEqual({
      command: 'import_cable_list',
      params: { rows: [cableParams('C-1')] },
    });
    const modern = one(equipmentDoc(), cableParams('C-1'));
    const last = modern.featureHistory.at(-1)!;
    const legacy = {
      ...modern,
      featureHistory: [...modern.featureHistory.slice(0, -1), { ...last, name: 'add_cable', params: cableParams('C-1') }],
    };
    const loaded = deserializeDocument(serializeDocument(legacy));
    expect(loaded.featureHistory.at(-1)).toMatchObject({ name: 'import_cable_list', params: { rows: [cableParams('C-1')] } });
    expect(getElectrical(execute(loaded, 'replay_history', {}).document).cables).toEqual(getElectrical(modern).cables);
    expect(execute(equipmentDoc(), 'add_cable', cableParams('C-1')).rejected).toBe(true);
  });

  it('is pure', () => {
    const doc = equipmentDoc();
    expectPure(doc, () => execute(doc, 'import_cable_list', { rows: [cableParams('C-1')] }));
  });
});

describe('import_cable_list', () => {
  const rows = [
    { tag: 'A-1', odMm: 20, bendFactor: 8, segregation: 'lv_power', from: 'MCC-1', to: 'PM-101' },
    {
      tag: 'A-2',
      odMm: 12,
      bendFactor: 6,
      segregation: 'control',
      from: 'MCC-1',
      to: { equipment: 'PM-101', point: [20000, 15000, 900] },
      kgPerM: 0.2,
    },
  ];

  it('imports rows all-or-none with ids in row order', () => {
    const result = ok(equipmentDoc(), 'import_cable_list', { rows });
    expect(result.affected).toHaveLength(2);
    expect(getElectrical(result.document).cableOrder.map((id) => getElectrical(result.document).cables[id]!.tag)).toEqual(['A-1', 'A-2']);
  });

  it('imports CSV text (quotes, semicolons, point columns)', () => {
    const csv =
      'tag;odMm;bendFactor;segregation;from;to;toPoint;type\nB-1;20;8;lv_power;MCC-1;PM-101;20000 15000 1000;"XLPE ""3x95"""\nB-2;12;6;control;MCC-1;PM-101;;';
    const doc = apply(equipmentDoc(), 'import_cable_list', { csv });
    const cables = Object.values(getElectrical(doc).cables);
    expect(cables[0]).toMatchObject({ tag: 'B-1', type: 'XLPE "3x95"', to: { equipment: 'PM-101', point: [20000, 15000, 1000] } });
    expect(cables[1]).toMatchObject({ tag: 'B-2', odMm: 12 });
    const comma = apply(equipmentDoc(), 'import_cable_list', {
      csv: 'tag,odMm,bendFactor,segregation,from,to\nB-1,20,8,lv_power,MCC-1,PM-101',
    });
    expect(getElectrical(comma).cableOrder).toHaveLength(1);
    const tab = apply(equipmentDoc(), 'import_cable_list', {
      csv: 'tag\todMm\tbendFactor\tsegregation\tfrom\tto\nB-1\t20\t8\tlv_power\tMCC-1\tPM-101',
    });
    expect(getElectrical(tab).cableOrder).toHaveLength(1);
  });

  it('refuses the whole import on one bad row, naming it, and unusable input', () => {
    const doc = equipmentDoc();
    expectRefusal(doc, 'import_cable_list', { rows: [rows[0], { ...rows[1], odMm: 0 }] }, 'ELC_CABLE_DATA_MISSING', 'rows.1');
    expectRefusal(doc, 'import_cable_list', { rows: [rows[0], { ...rows[1], to: 'NOPE' }] }, 'ELC_CABLE_END_UNKNOWN', 'rows.1');
    expectRefusal(doc, 'import_cable_list', { rows: [rows[0], rows[0]] }, 'ELC_CABLE_DUPLICATE', 'rows.1.tag');
    expectRefusal(doc, 'import_cable_list', { rows: [] }, 'ELC_IMPORT_INVALID');
    expectRefusal(doc, 'import_cable_list', {}, 'ELC_IMPORT_INVALID');
    expectRefusal(doc, 'import_cable_list', { rows, csv: 'x' }, 'ELC_IMPORT_INVALID');
    expectRefusal(doc, 'import_cable_list', { csv: 'tag' }, 'ELC_IMPORT_INVALID', 'csv');
    expectRefusal(doc, 'import_cable_list', { csv: 'tag,odMm\nA,1,2' }, 'ELC_IMPORT_INVALID', 'csv');
    expectRefusal(doc, 'import_cable_list', { csv: `tag,odMm\n${'A,1\n'.repeat(20001)}` }, 'ELC_IMPORT_INVALID', 'csv');
  });

  it('is pure', () => {
    const doc = equipmentDoc();
    expectPure(doc, () => execute(doc, 'import_cable_list', { rows }));
  });
});

describe('route_cables', () => {
  it('VC-S3P-09: drop 3500 + 20000 + 15000 + drop 3000 = 41500 mm corner to corner', () => {
    const closed = forms.raceway['VC-S3P-09']!;
    const routed = routeData(apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-101')] }));
    const cable = routed.cables[0]!;
    expect(cable.routedLengthMm).toBeCloseTo(closed['routedLengthMm'] as number, 6);
    expect([cable.startDropMm, cable.endDropMm]).toEqual([3500, 3000]);
    expect(cable.edgeIds).toHaveLength(2);
    expect(cable.edgeIds[0]).toMatch(/\/s0\/p0$/);
    expect(cable.runs).toHaveLength(1);
    expect(routed.failures).toEqual([]);
  });

  it('stores the path (points from end to end), replaces it on a second run and is deterministic', () => {
    const doc = routedDoc();
    const [id, path] = Object.entries(getElectrical(doc).paths)[0]!;
    expect(path.points).toEqual([
      [0, 0, 500],
      [0, 0, 4000],
      [20000, 0, 4000],
      [20000, 15000, 4000],
      [20000, 15000, 1000],
    ]);
    const again = apply(doc, 'route_cables', { cableIds: ['C-101'] });
    expect(getElectrical(again).paths[id]).toEqual(path);
  });

  it('drops to the closest point inside a leg and measures along the edges from there', () => {
    const doc = apply(trayDoc(), 'import_cable_list', {
      rows: [{ ...cableParams('M-1'), from: [5000, 0, 1000], to: [20000, 7000, 1000] }],
    });
    const cable = routeData(doc).cables[0]!;
    expect(cable.routedLengthMm).toBeCloseTo(3000 + 15000 + 7000 + 3000, 6);
    expect(cable.edgeIds).toHaveLength(2);
  });

  it('uses the single edge when both ends drop onto the same leg', () => {
    const doc = apply(trayDoc(), 'import_cable_list', { rows: [{ ...cableParams('S-1'), from: [2000, 0, 500], to: [8000, 0, 500] }] });
    const cable = routeData(doc).cables[0]!;
    expect(cable.routedLengthMm).toBeCloseTo(3500 + 6000 + 3500, 6);
    expect(cable.edgeIds).toHaveLength(1);
  });

  it('breaks equal-length ties deterministically: two equal bridges between two hosts always give the same route', () => {
    const full = { ...LADDER_SPEC, id: 'FULL', fittings: ['bend', 'tee', 'cross'] };
    const base = { specId: 'FULL', type: 'ladder', widthMm: 300, segregation: 'lv_power' };
    let doc = withSpec(equipmentDoc(), full);
    doc = apply(doc, 'route_containment', { ...base, from: { point: [0, -1000, 4000] }, legs: [{ direction: '+Y', length: 12000 }] });
    doc = apply(doc, 'route_containment', { ...base, from: { point: [10000, -1000, 4000] }, legs: [{ direction: '+Y', length: 12000 }] });
    doc = apply(doc, 'route_containment', { ...base, from: { point: [0, 0, 4000] }, legs: [{ direction: '+X', length: 10000 }] });
    doc = apply(doc, 'route_containment', { ...base, from: { point: [0, 10000, 4000] }, legs: [{ direction: '+X', length: 10000 }] });
    doc = apply(doc, 'import_cable_list', { rows: [{ ...cableParams('T-1'), from: [0, 5000, 500], to: [10000, 5000, 500] }] });
    const first = routeData(doc).cables[0]!;
    expect(first.routedLengthMm).toBeCloseTo(3500 + 5000 + 10000 + 5000 + 3500, 6);
    const bridge = getElectrical(doc).runOrder[2]!;
    expect(first.runs).toContain(bridge);
    expect(routeData(doc).cables[0]!.edgeIds).toEqual(first.edgeIds);
  });

  it('routes a cable of another class through its own partition of a barrier run and refuses classes with no containment', () => {
    let doc = withSpec(equipmentDoc());
    doc = apply(doc, 'route_containment', {
      specId: 'LADDER-300',
      type: 'ladder',
      widthMm: 300,
      barriers: [150],
      classes: ['lv_power', 'control'],
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 10000 }],
    });
    doc = apply(doc, 'import_cable_list', {
      rows: [{ ...cableParams('K-1'), segregation: 'control', from: [0, 0, 500], to: [10000, 0, 500] }],
    });
    const cable = routeData(doc).cables[0]!;
    expect(cable.edgeIds[0]).toMatch(/\/s0\/p1$/);
    const data1 = apply(doc, 'import_cable_list', { rows: [{ ...cableParams('D-1'), segregation: 'data' }] });
    expectRefusal(data1, 'route_cables', { cableIds: ['D-1'] }, 'ELC_UNROUTABLE');
    const mixed = execute(data1, 'route_cables', { all: true });
    expect(mixed.rejected).toBeUndefined();
    expect((mixed.data as RouteData).failures.map((failure) => failure.tag)).toEqual(['D-1']);
    expect(mixed.summary).toContain('1 unroutable');
  });

  it('reports containment that is not connected, unknown cables and an empty selection', () => {
    let doc = withSpec(equipmentDoc());
    const base = { specId: 'LADDER-300', type: 'ladder', widthMm: 300, segregation: 'lv_power' };
    doc = apply(doc, 'route_containment', { ...base, from: { point: [0, 0, 4000] }, legs: [{ direction: '+X', length: 3000 }] });
    doc = apply(doc, 'route_containment', { ...base, from: { point: [20000, 15000, 4000] }, legs: [{ direction: '+X', length: 3000 }] });
    doc = apply(doc, 'import_cable_list', { rows: [cableParams('U-1')] });
    const refused = expectRefusal(doc, 'route_cables', { all: true }, 'ELC_UNROUTABLE');
    expect(refused.summary).toContain('not connected');
    expectRefusal(doc, 'route_cables', { cableIds: ['NOPE'] }, 'ELC_UNKNOWN_CABLE', 'cableIds');
    expectRefusal(doc, 'route_cables', {}, 'ELC_UNKNOWN_CABLE');
    expectRefusal(equipmentDoc(), 'route_cables', { all: true }, 'ELC_UNKNOWN_CABLE');
  });

  it('flags a stored path that a containment edit broke (ELC_ROUTE_BROKEN, schedule row broken)', () => {
    const doc = routedDoc();
    const runId = getElectrical(doc).runOrder[0]!;
    const edited = apply(doc, 'delete_containment_run', { runId });
    expect(check(edited).counts.byCode['ELC_ROUTE_BROKEN']).toBe(1);
    const rows = data<{ rows: Array<{ broken: boolean }> }>(edited, 'cable_schedule', { allowanceMm: 0 }).rows;
    expect(rows[0]?.broken).toBe(true);
    expectRefusal(edited, 'route_cables', { all: true }, 'ELC_UNROUTABLE');
  });

  it('is pure', () => {
    const doc = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('P-1')] });
    expectPure(doc, () => execute(doc, 'route_cables', { all: true }));
  });

  it('keeps a document without containment unchanged', () => {
    const doc = createEmptyDocument();
    expectNoOp(execute(doc, 'check_electrical', {}), doc, 'no findings');
  });
});
