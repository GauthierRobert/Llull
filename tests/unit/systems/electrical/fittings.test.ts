/** S3P-M3 round 2: reducers (width / size change), tees and crosses (runs started on or ending on another run), ELC_OPEN_END, takeoff and IFC of the fittings. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { CONDUIT_SPEC, LADDER_SPEC, cableParams, check, equipmentDoc, withSpec } from './fixtures';

const FULL = { ...LADDER_SPEC, id: 'FULL', fittings: ['bend', 'reducer', 'tee', 'cross'], reducerLengthMm: 300 };
const base = { specId: 'FULL', type: 'ladder', widthMm: 300, segregation: 'lv_power' };
const host = (doc: CadDocument, extra: Record<string, unknown> = {}): CadDocument =>
  apply(doc, 'route_containment', { ...base, from: { point: [0, 0, 4000] }, legs: [{ direction: '+X', length: 10000 }], ...extra });
const hostId = (doc: CadDocument): string => getElectrical(doc).runOrder[0] as string;
const scene = (spec: object = FULL): CadDocument => withSpec(equipmentDoc(), spec);
const tee = (doc: CadDocument, extra: Record<string, unknown> = {}): CadDocument =>
  apply(doc, 'route_containment', { ...base, from: { run: hostId(doc), at: 4000 }, legs: [{ direction: '+Y', length: 5000 }], ...extra });

describe('reducers', () => {
  const stepped = (doc: CadDocument): CadDocument =>
    host(doc, {
      legs: [
        { direction: '+X', length: 5000 },
        { direction: '+X', length: 5000, widthMm: 150 },
      ],
    });

  it('a leg width change places a spec reducer: body entity, takeoff by size pair, IFC REDUCER, the narrow leg is drawn narrower', () => {
    const doc = stepped(scene());
    const id = hostId(doc);
    expect(doc.entities[`${id}/reducer-1`]?.kind).toBe('mesh');
    const takeoff = data<{ fittings: Array<Record<string, unknown>>; containment: Array<{ size: string; lengthM: number }> }>(
      doc,
      'electrical_takeoff',
      {},
    );
    expect(takeoff.fittings).toEqual([{ kind: 'reducer', type: 'ladder', size: '300 mm / 150 mm', count: 1 }]);
    expect(takeoff.containment.map((group) => [group.size, group.lengthM])).toEqual([
      ['300 mm', 5],
      ['150 mm', 5],
    ]);
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    expect(ifc.match(/IFCCABLECARRIERFITTING\(.*\.REDUCER\.\);/g)).toHaveLength(1);
  });

  it('refuses a change the spec cannot make (no reducer, no length), a width it lacks, barriers and a leg too short for the reducer', () => {
    const none = scene({ ...FULL, id: 'FULL', fittings: ['bend'] });
    expectRefusal(
      none,
      'route_containment',
      {
        ...base,
        from: { point: [0, 0, 4000] },
        legs: [
          { direction: '+X', length: 5000 },
          { direction: '+X', length: 5000, widthMm: 150 },
        ],
      },
      'ELC_NO_FITTING',
    );
    const noLength = scene({ ...FULL, reducerLengthMm: undefined });
    expectRefusal(
      noLength,
      'route_containment',
      {
        ...base,
        from: { point: [0, 0, 4000] },
        legs: [
          { direction: '+X', length: 5000 },
          { direction: '+X', length: 5000, widthMm: 150 },
        ],
      },
      'ELC_NO_FITTING',
    );
    const doc = scene();
    const go = (legs: unknown[], extra: Record<string, unknown> = {}): ReturnType<typeof execute> =>
      execute(doc, 'route_containment', { ...base, from: { point: [0, 0, 4000] }, legs, ...extra });
    expect(
      go([
        { direction: '+X', length: 5000 },
        { direction: '+X', length: 5000, widthMm: 275 },
      ]).error?.code,
    ).toBe('ELC_ROUTE_INVALID');
    expect(
      go([
        { direction: '+X', length: 5000 },
        { direction: '+X', length: 5000, size: '1' },
      ]).error?.code,
    ).toBe('ELC_ROUTE_INVALID');
    expect(
      go(
        [
          { direction: '+X', length: 5000 },
          { direction: '+X', length: 5000, widthMm: 150 },
        ],
        { segregation: undefined, barriers: [100], classes: ['lv_power', 'data'] },
      ).error?.code,
    ).toBe('ELC_ROUTE_INVALID');
    expect(
      go([
        { direction: '+X', length: 5000 },
        { direction: '+X', length: 200, widthMm: 150 },
      ]).error?.code,
    ).toBe('ELC_ROUTE_INVALID');
  });

  it('a conduit changes size with size', () => {
    const spec = {
      ...CONDUIT_SPEC,
      conduitSizes: [...CONDUIT_SPEC.conduitSizes, { size: '2', innerDiameterMm: 52.5, outerDiameterMm: 60 }],
      fittings: ['bend', 'reducer'],
      reducerLengthMm: 200,
    };
    const doc = withSpec(equipmentDoc(), spec);
    const routed = apply(doc, 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '2',
      segregation: 'lv_power',
      from: { point: [0, 0, 4000] },
      legs: [
        { direction: '+X', length: 3000 },
        { direction: '+X', length: 3000, size: '1' },
      ],
    });
    expect(data<{ fittings: Array<{ size: string }> }>(routed, 'electrical_takeoff', {}).fittings[0]?.size).toBe('2 / 1');
    expectRefusal(
      doc,
      'route_containment',
      {
        specId: 'EMT',
        type: 'conduit',
        size: '2',
        segregation: 'lv_power',
        from: { point: [0, 0, 4000] },
        legs: [
          { direction: '+X', length: 3000 },
          { direction: '+X', length: 3000, widthMm: 150 },
        ],
      },
      'ELC_ROUTE_INVALID',
    );
  });

  it('computes fill per leg width: 30 x 20 mm overfills the 150 mm leg (0.628) but not the 300 mm leg (0.314)', () => {
    let doc = stepped(scene());
    const rows = Array.from({ length: 30 }, (_, k) => ({ ...cableParams(`R-${k}`, 20, 8), from: [100, 0, 500], to: [9900, 0, 500] }));
    doc = apply(apply(doc, 'import_cable_list', { rows }), 'route_cables', { all: true });
    const fills = check(doc).findings.filter((finding) => finding.code === 'ELC_TRAY_FILL');
    expect(fills).toHaveLength(1);
    expect(fills[0]?.detail['widthMm']).toBe(150);
    expect(fills[0]?.detail['fill']).toBeCloseTo((30 * Math.PI * 100) / (150 * 100), 6);
  });

  it('two runs that meet end to end with different widths form a reducer junction; the spec must have it', () => {
    const doc = host(scene(), { legs: [{ direction: '+X', length: 5000 }] });
    const joined = apply(doc, 'route_containment', {
      ...base,
      widthMm: 150,
      from: { point: [5000, 0, 4000] },
      legs: [{ direction: '+X', length: 5000 }],
    });
    expect(data<{ fittings: Array<Record<string, unknown>> }>(joined, 'electrical_takeoff', {}).fittings).toEqual([
      { kind: 'reducer', type: 'ladder', size: '300 mm / 150 mm', count: 1 },
    ]);
    const lacking = host(scene({ ...FULL, fittings: ['bend'] }), { legs: [{ direction: '+X', length: 5000 }] });
    expectRefusal(
      lacking,
      'route_containment',
      { ...base, widthMm: 150, from: { point: [5000, 0, 4000] }, legs: [{ direction: '+X', length: 5000 }] },
      'ELC_NO_FITTING',
    );
  });
});

describe('tees and crosses', () => {
  it('starts a branch on another run at a distance: a tee splits the host edge, cables route through the junction', () => {
    const doc = tee(host(scene()));
    const [hostRun, branch] = getElectrical(doc).runOrder.map((id) => getElectrical(doc).runs[id]!);
    expect(branch?.start).toEqual([4000, 0, 4000]);
    expect(hostRun?.id).toBe(hostId(doc));
    const withCable = apply(doc, 'import_cable_list', {
      rows: [{ ...cableParams('T-1', 20, 8), from: [4000, 5000, 500], to: [10000, 0, 500] }],
    });
    const route = data<{ cables: Array<{ routedLengthMm: number; edgeIds: string[] }> }>(withCable, 'route_cables', { all: true })
      .cables[0]!;
    expect(route.routedLengthMm).toBeCloseTo(3500 + 5000 + 6000 + 3500, 6);
    expect(route.edgeIds.some((id) => id.includes('/s0.1/p0'))).toBe(true);
    expect(data<{ fittings: Array<Record<string, unknown>> }>(doc, 'electrical_takeoff', {}).fittings).toEqual([
      { kind: 'tee', type: 'ladder', size: '300 mm', count: 1 },
    ]);
  });

  it('fill is per side of the tee: cables on the far side of the host do not load the near side', () => {
    let doc = tee(host(scene()));
    const rows = Array.from({ length: 60 }, (_, k) => ({ ...cableParams(`F-${k}`, 20, 8), from: [4000, 5000, 500], to: [10000, 0, 500] }));
    doc = apply(apply(doc, 'import_cable_list', { rows }), 'route_cables', { all: true });
    const messages = (doc: CadDocument): string[] =>
      data<{ findings: Array<{ code: string; message: string }> }>(doc, 'check_electrical', {})
        .findings.filter((f) => f.code === 'ELC_TRAY_FILL')
        .map((f) => f.message);
    const text = messages(doc).join('|');
    expect(text).toContain('/s0.1/p0');
    expect(text).not.toContain('/s0.0/p0');
  });

  it('two branches at one point make a cross; each needs its fitting in the host spec', () => {
    const one = tee(host(scene()));
    const two = apply(one, 'route_containment', {
      ...base,
      from: { run: hostId(one), at: 4000 },
      legs: [{ direction: '-Y', length: 5000 }],
    });
    expect(data<{ fittings: Array<Record<string, unknown>> }>(two, 'electrical_takeoff', {}).fittings).toEqual([
      { kind: 'cross', type: 'ladder', size: '300 mm', count: 1 },
    ]);
    const ifc = data<{ ifc: string; electrical: { fittingCount: number } }>(two, 'export_ifc', {});
    expect(ifc.ifc.match(/\.CROSS\.\);/g)).toHaveLength(1);
    const noCross = tee(host(scene({ ...FULL, fittings: ['bend', 'tee'] })));
    expectRefusal(
      noCross,
      'route_containment',
      { ...base, from: { run: hostId(noCross), at: 4000 }, legs: [{ direction: '-Y', length: 5000 }] },
      'ELC_NO_FITTING',
    );
    const noTee = host(scene({ ...FULL, fittings: ['bend'] }));
    expectRefusal(
      noTee,
      'route_containment',
      { ...base, from: { run: hostId(noTee), at: 4000 }, legs: [{ direction: '+Y', length: 5000 }] },
      'ELC_NO_FITTING',
    );
  });

  it('a run that ends inside another run is a tee too (checked against the host spec)', () => {
    const doc = host(scene());
    const ending = apply(doc, 'route_containment', {
      ...base,
      from: { point: [4000, 5000, 4000] },
      legs: [{ direction: '-Y', length: 5000 }],
    });
    expect(data<{ fittings: Array<{ kind: string }> }>(ending, 'electrical_takeoff', {}).fittings.map((fit) => fit.kind)).toEqual(['tee']);
    const noTee = host(scene({ ...FULL, fittings: ['bend'] }));
    expectRefusal(
      noTee,
      'route_containment',
      { ...base, from: { point: [4000, 5000, 4000] }, legs: [{ direction: '-Y', length: 5000 }] },
      'ELC_NO_FITTING',
    );
  });

  it('refuses a branch start that is not on a straight stretch of a compatible run', () => {
    const doc = host(scene(), {
      legs: [
        { direction: '+X', length: 5000 },
        { direction: '+Y', length: 5000 },
      ],
    });
    const id = hostId(doc);
    const go = (from: Record<string, unknown>, extra: Record<string, unknown> = {}): ReturnType<typeof execute> =>
      execute(doc, 'route_containment', { ...base, from, legs: [{ direction: '+Z', length: 3000 }], ...extra });
    expect(go({ run: 'nope', at: 100 }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ run: id }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ run: id, at: 99999 }).summary).toContain('beyond the end');
    expect(go({ run: id, at: 4900 }).summary).toContain('bend or reducer');
    expect(go({ run: id, at: 2000 }, { legs: [{ direction: '+X', length: 3000 }] }).summary).toContain('parallel');
    expect(go({ run: id, at: 2000 }, { segregation: 'data' }).summary).toContain('only equal classes');
    expect(go({ run: id, at: 2000 }, { tiers: { count: 2, pitchMm: 400 } }).error?.code).toBe('ELC_TIERS_UNSUPPORTED');
    const conduit = withSpec(doc, CONDUIT_SPEC);
    expect(
      execute(conduit, 'route_containment', {
        specId: 'EMT',
        type: 'conduit',
        size: '1',
        segregation: 'lv_power',
        from: { run: id, at: 2000 },
        legs: [{ direction: '+Z', length: 3000 }],
      }).summary,
    ).toContain('cannot branch');
    const partitioned = apply(scene(), 'route_containment', {
      ...base,
      segregation: undefined,
      barriers: [150],
      classes: ['lv_power', 'data'],
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 5000 }],
    });
    expect(
      execute(partitioned, 'route_containment', {
        ...base,
        from: { run: hostId(partitioned), at: 2000 },
        legs: [{ direction: '+Z', length: 3000 }],
      }).summary,
    ).toContain('barriers');
  });

  it('is pure and survives save / load and replay with its junction', () => {
    const doc = host(scene());
    expectPure(doc, () =>
      execute(doc, 'route_containment', { ...base, from: { run: hostId(doc), at: 4000 }, legs: [{ direction: '+Y', length: 5000 }] }),
    );
    const full = tee(
      apply(
        host(scene(), {
          legs: [
            { direction: '+X', length: 5000 },
            { direction: '+X', length: 5000, widthMm: 150 },
          ],
        }),
        'import_cable_list',
        { rows: [cableParams('P-1')] },
      ),
    );
    const loaded = deserializeDocument(serializeDocument(full));
    expect(getElectrical(loaded)).toEqual(getElectrical(full));
    expect(loaded.entities).toEqual(full.entities);
    const replayed = execute(full, 'replay_history', {}).document;
    expect(getElectrical(replayed)).toEqual(getElectrical(full));
  });
});

describe('ELC_OPEN_END', () => {
  const open = (doc: CadDocument): Array<{ ids: string[]; detail: Record<string, unknown> }> =>
    data<{ findings: Array<{ code: string; ids: string[]; detail: Record<string, unknown> }> }>(
      doc,
      'check_electrical',
      {},
    ).findings.filter((finding) => finding.code === 'ELC_OPEN_END');

  it('flags a run end connected to nothing; ends above equipment, ends joined to runs and the end a cable path attaches to are connected', () => {
    const away = host(scene(), { from: { point: [0, 8000, 4000] } });
    expect(open(away).map((finding) => finding.detail['end'])).toEqual(['start', 'end']);
    const above = host(scene(), {
      from: { point: [0, 0, 4000] },
      legs: [
        { direction: '+X', length: 20000 },
        { direction: '+Y', length: 15000 },
      ],
    });
    expect(open(above)).toEqual([]);
    const joined = tee(host(scene(), { from: { point: [0, 0, 4000] } }));
    expect(open(joined).map((finding) => finding.ids[0])).toEqual([hostId(joined), getElectrical(joined).runOrder[1]]);
    const cabled = apply(
      apply(away, 'import_cable_list', { rows: [{ ...cableParams('O-1'), from: [0, 8000, 500], to: [10000, 8000, 500] }] }),
      'route_cables',
      { all: true },
    );
    expect(open(cabled)).toEqual([]);
  });

  it('a rotated equipment footprint is honoured', () => {
    const rotated = apply(createRotated(), 'route_containment', {
      ...base,
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 3000 }],
    });
    expect(open(rotated).map((finding) => finding.detail['end'])).toEqual(['end']);
  });

  it('reports a junction the spec cannot make as ELC_NO_FITTING', () => {
    const withTee = tee(host(scene()));
    const respec = apply(withTee, 'import_containment_spec', { spec: { ...FULL, fittings: ['bend'] }, replace: true });
    expect(check(respec).counts.byCode['ELC_NO_FITTING']).toBeGreaterThanOrEqual(1);
  });
});

function createRotated(): CadDocument {
  return apply(withSpec(equipmentDoc(), FULL), 'add_equipment', {
    name: 'Skid',
    mark: 'SK-1',
    location: [0, 0],
    size: [4000, 600, 1000],
    angle: Math.PI / 2,
  });
}
