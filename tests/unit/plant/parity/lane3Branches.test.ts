/** Branch coverage of the S3P audit lane 3 code: behaviours not reached by the feature suites (load validation, refusals, degenerate inputs). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { resolveDesigned } from '@aec/systems/supports/designed/resolve';
import { getSupports } from '@aec/systems/supports/model';
import { bodyOf } from '@aec/systems/interference/distance/bodies';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { check, withSpec } from '../../systems/electrical/fixtures';
import { addEquipment, assignPump, libraryDocument } from '../data/dataFixtures';
import { cs150Document } from '../piping/rteFixtures';
import { routedPumpToVessel } from '../piping/rteFixtures';
import { STRUT_CATALOG, straightLine } from '../../systems/supports/trapezeFixtures';

const BANK = {
  id: 'DB',
  types: ['duct_bank', 'reservation', 'conduit'],
  conduitSizes: [{ size: 'C100', innerDiameterMm: 100, outerDiameterMm: 110, bendRadiusMm: 600 }],
  ductBanks: [{ name: '2x2', rows: 2, columns: 2, conduitSize: 'C100', pitchMm: 200, coverMm: 75 }],
  horizontalBendRadiusMm: 600,
  verticalBendRadiusMm: 600,
  status: 'approved',
};
const bank = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  specId: 'DB',
  type: 'duct_bank',
  size: '2x2',
  segregation: 'lv_power',
  from: { point: [0, 0, 0] },
  legs: [{ direction: '+X', length: 5000 }],
  ...extra,
});

describe('electrical: duct bank / reservation load validation and takeoff', () => {
  const doc = apply(
    apply(withSpec(createEmptyDocument(), BANK), 'route_containment', bank()),
    'route_containment',
    bank({ from: { point: [0, 3000, 0] } }),
  );
  const slice = getElectrical(doc);
  const [first, second] = slice.runOrder as [string, string];
  const bad = (id: string, patch: Record<string, unknown>): string =>
    electricalErrors({ ...slice, runs: { ...slice.runs, [id]: { ...slice.runs[id], ...patch } } }).join(' | ');

  it('rejects inconsistent type records', () => {
    expect(electricalErrors(slice)).toEqual([]);
    expect(bad(first, { ways: 3 })).toContain('ways');
    expect(bad(first, { size: 'nope' })).toContain('not a configuration');
    expect(bad(first, { heightMm: 10 })).toContain('only a reservation');
    expect(bad(first, { type: 'conduit', size: 'C100' })).toContain('only a duct bank has ways');
    expect(bad(first, { type: 'reservation', widthMm: 100 })).toContain('needs widthMm and heightMm');
    expect(bad(first, { specId: 'GONE' })).toContain('does not exist');
  });

  it('sums two runs of one configuration in the takeoff and skips a run whose spec is gone', () => {
    const lines = data<{ ductBanks: Array<{ runs: number; conduitLengthM: number }> }>(doc, 'electrical_takeoff', {}).ductBanks;
    expect(lines).toEqual([expect.objectContaining({ runs: 2, conduitLengthM: 40 })]);
    const orphan = { ...doc, systems: { ...doc.systems, electrical: { ...slice, specs: {} } } } as CadDocument;
    expect(data<{ ductBanks: unknown[] }>(orphan, 'electrical_takeoff', {}).ductBanks).toEqual([]);
    expect(second).toBeDefined();
  });

  it('a reservation without a spec fill limit is ELC_SPEC_UNVERIFIED and carries no undesigned warning without cables', () => {
    const reserved = apply(withSpec(createEmptyDocument(), BANK), 'reserve_cableway', {
      specId: 'DB',
      widthMm: 500,
      heightMm: 200,
      segregation: 'control',
      from: [0, 0, 3000],
      legs: [{ direction: '+X', length: 4000 }],
    });
    const withCable = apply(reserved, 'import_cable_list', {
      rows: [{ tag: 'R', odMm: 20, bendFactor: 6, segregation: 'control', from: { point: [0, 0, 2000] }, to: { point: [4000, 0, 2000] } }],
    });
    expect(check(reserved).findings.map((f) => f.code)).not.toContain('ELC_RESERVATION_UNDESIGNED');
    const routed = apply(withCable, 'route_cables', { all: true });
    expect(check(routed).findings.map((f) => f.code)).toEqual(
      expect.arrayContaining(['ELC_SPEC_UNVERIFIED', 'ELC_RESERVATION_UNDESIGNED']),
    );
  });
});

describe('duct bank takeoff ordering', () => {
  it('lists configurations sorted by name and counts a run that no longer derives as zero length', () => {
    const spec = {
      ...BANK,
      ductBanks: [...BANK.ductBanks, { name: '1x3', rows: 1, columns: 3, conduitSize: 'C100', pitchMm: 200, coverMm: 75 }],
    };
    let doc = apply(withSpec(createEmptyDocument(), spec), 'route_containment', bank());
    doc = apply(doc, 'route_containment', bank({ size: '1x3', from: { point: [0, 3000, 0] } }));
    doc = apply(doc, 'route_containment', bank({ size: '1x3', from: { point: [0, 6000, 0] } }));
    const lines = data<{ ductBanks: Array<{ size: string; runs: number }> }>(doc, 'electrical_takeoff', {}).ductBanks;
    expect(lines.map((line) => [line.size, line.runs])).toEqual([
      ['1x3', 2],
      ['2x2', 1],
    ]);
    const replaced = apply(doc, 'import_containment_spec', { spec: { ...spec, ductBanks: [spec.ductBanks[0]] }, replace: true });
    expect(data<{ ductBanks: Array<{ size: string }> }>(replaced, 'electrical_takeoff', {}).ductBanks.map((line) => line.size)).toEqual([
      '2x2',
    ]);
  });
});

describe('duct bank takeoff with a run that no longer derives', () => {
  it('counts the run but gives it no length when the spec lost its bend radius', () => {
    let doc = apply(
      withSpec(createEmptyDocument(), BANK),
      'route_containment',
      bank({
        legs: [
          { direction: '+X', length: 5000 },
          { direction: '+Y', length: 5000 },
        ],
      }),
    );
    const noBend = {
      ...BANK,
      conduitSizes: [{ size: 'C100', innerDiameterMm: 100, outerDiameterMm: 110 }],
      horizontalBendRadiusMm: undefined,
      verticalBendRadiusMm: undefined,
    };
    doc = apply(doc, 'import_containment_spec', { spec: noBend, replace: true });
    const lines = data<{ ductBanks: Array<{ runs: number; lengthM: number }> }>(doc, 'electrical_takeoff', {}).ductBanks;
    expect(lines).toEqual([expect.objectContaining({ runs: 1, lengthM: 0 })]);
  });
});

describe('plant filters: remaining branches', () => {
  const scene = (): { doc: CadDocument; id: string } => {
    const added = addEquipment(libraryDocument(), { name: 'P', location: [0, 0] });
    const assigned = assignPump(added.doc, added.id);
    return { doc: assigned.doc, id: assigned.objectId };
  };

  it('prunes fixed sets only: a live set survives unassign; a set over a space whose host is gone is skipped', () => {
    const { doc, id } = scene();
    let next = apply(doc, 'define_object_filter', { id: 'f', name: 'f', kind: 'simple', conditions: [{ field: 'tag', op: 'exists' }] });
    next = apply(next, 'define_select_set', { id: 'live', name: 'l', filter: 'f' });
    next = apply(next, 'unassign_plant_object', { objects: [id] });
    expect(data<{ count: number }>(next, 'apply_object_filter', { selectSet: 'live' }).count).toBe(0);
    const spaced = apply(doc, 'attach_space', {
      objectId: Object.values(doc.building?.elements ?? {})[0]?.id,
      kind: 'area',
      offset: [0, 0, 0],
      size: [1000, 1000, 1000],
    });
    const orphan = apply(spaced, 'delete_building_element', { elementIds: [Object.values(doc.building?.elements ?? {})[0]?.id] });
    const filtered = apply(orphan, 'define_object_filter', {
      id: 's',
      name: 's',
      kind: 'simple',
      conditions: [{ field: 'space', op: 'exists' }],
    });
    expect(data<{ count: number }>(filtered, 'apply_object_filter', { filter: 's' }).count).toBe(0);
  });

  it('refuses mixed shapes and an unknown filter in a compound', () => {
    const { doc } = scene();
    const c = [{ field: 'tag', op: 'exists' }];
    const refuse = (params: Record<string, unknown>): void =>
      void expectRefusal(doc, 'define_object_filter', { id: 'x', name: 'x', ...params }, 'DAT_FILTER_INVALID');
    refuse({ kind: 'compound', operator: 'and', filterIds: ['a', 'b'], asks: [{ param: 'p', field: 'tag', op: 'eq' }] });
    refuse({ kind: 'asking', asks: [{ param: 'p', field: 'tag', op: 'eq' }], operator: 'and' });
    refuse({ kind: 'simple', conditions: c, filterIds: ['a'] });
    refuse({ kind: 'asking', asks: [{ param: 'p', field: 'Nope', op: 'eq' }] });
    refuse({ kind: 'compound', operator: 'not', filterIds: ['a'], conditions: c });
  });
});

describe('supports and bodies: degenerate inputs', () => {
  it('resolveDesigned names a frame missing its dimension and an unknown section / run', () => {
    const line = straightLine(cs150Document(), '1001', 0);
    const doc = apply(line.doc, 'import_support_catalog', {
      catalog: { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, { type: 'H', heightMm: 100, ratedLoadN: 1e6, source: 's' }] },
    });
    const base = {
      id: 'hdsg-1',
      mark: 'D',
      runId: line.runId,
      alongMm: 5000,
      section: 'H',
      widthMm: 1000,
      base: { kind: 'elevation' as const, elevationMm: 0 },
    };
    const code = (frame: 'box_frame' | 'i_frame' | 'cantilever', extra: object = {}): string => {
      const r = resolveDesigned(doc, { ...base, frame, ...extra });
      return r.ok ? 'ok' : r.code;
    };
    expect(code('box_frame')).toBe('HSP_DESIGNED_GEOMETRY');
    expect(code('i_frame')).toBe('HSP_DESIGNED_GEOMETRY');
    expect(code('cantilever', { widthMm: undefined })).toBe('HSP_DESIGNED_GEOMETRY');
    expect(code('box_frame', { heightMm: 400 })).toBe('ok');
    expect(resolveDesigned(doc, { ...base, frame: 'box_frame', heightMm: 400, section: 'X' })).toMatchObject({
      code: 'HSP_DESIGNED_SECTION',
    });
    expect(resolveDesigned(doc, { ...base, frame: 'box_frame', heightMm: 400, runId: 'nope' })).toMatchObject({ code: 'HSP_LINE_UNKNOWN' });
    expect(getSupports(doc).designedOrder).toEqual([]);
    const bare = apply(doc, 'place_designed_support', {
      runId: line.runId,
      alongMm: 5000,
      frame: 'box_frame',
      section: 'H',
      widthMm: 1000,
      heightMm: 400,
      base: { kind: 'elevation', elevationMm: 0 },
    });
    const sheet = data<{ sheets: Array<{ content: string }> }>(bare, 'export_support_drawing', { supportId: 'DS-0001' });
    expect(sheet.sheets[0]?.content).toContain('BOX_FRAME');
  });

  it('bodyOf answers a routed line id (a model object without a body) with MIN_NO_GEOMETRY', () => {
    const { doc, line } = routedPumpToVessel();
    expect(bodyOf(doc, line)).toMatchObject({ ok: false, code: 'MIN_NO_GEOMETRY' });
    expect(execute(doc, 'measure_min_distance', { a: line, b: line }).rejected).toBe(true);
  });
});
