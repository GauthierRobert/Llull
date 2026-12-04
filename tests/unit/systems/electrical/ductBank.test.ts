/** S3P-ELE-02: duct banks (rows x columns conduits in a concrete envelope, one graph way and one fill each) and cableway reservations (free-size space cables route through before trays exist). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { buildGraph } from '@aec/systems/electrical/graph/containmentGraph';
import { ductBankSection } from '@aec/systems/electrical/route/ductBank';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { check, LADDER_SPEC, run, withSpec } from './fixtures';

const BANK_SPEC = {
  id: 'DB',
  types: ['duct_bank', 'reservation'],
  conduitSizes: [{ size: 'C100', innerDiameterMm: 100, outerDiameterMm: 110, bendRadiusMm: 600 }],
  ductBanks: [{ name: '2x3', rows: 2, columns: 3, conduitSize: 'C100', pitchMm: 200, coverMm: 75 }],
  horizontalBendRadiusMm: 600,
  verticalBendRadiusMm: 600,
  fillLimit: 0.4,
  fillLimitSource: 'project design basis (test)',
  status: 'approved',
};

const bankRoute = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  specId: 'DB',
  type: 'duct_bank',
  size: '2x3',
  segregation: 'lv_power',
  from: { point: [0, 0, -1000] },
  legs: [{ direction: '+X', length: 10000 }],
  ...overrides,
});

const bankDoc = (): CadDocument => apply(withSpec(createEmptyDocument(), BANK_SPEC), 'route_containment', bankRoute());

describe('duct_bank section closed form', () => {
  it('envelope = (n - 1) x pitch + OD + 2 x cover; net concrete = envelope area - ways x pi OD^2 / 4', () => {
    const spec = getElectrical(withSpec(createEmptyDocument(), BANK_SPEC)).specs['DB']!;
    const section = ductBankSection(spec, '2x3')!;
    expect(section.widthMm).toBe(2 * 200 + 110 + 150);
    expect(section.heightMm).toBe(200 + 110 + 150);
    expect(section.ways).toBe(6);
    expect(section.concreteAreaMm2).toBeCloseTo(660 * 460 - (6 * Math.PI * 110 * 110) / 4, 6);
    expect(ductBankSection(spec, 'nope')).toBeNull();
  });
});

describe('route_containment type duct_bank', () => {
  it('stores one run with one way (partition) per conduit and one graph edge per way', () => {
    const doc = bankDoc();
    const stored = run(doc);
    expect(stored).toMatchObject({ type: 'duct_bank', size: '2x3', ways: 6 });
    expect(stored.barriers).toEqual([1, 2, 3, 4, 5]);
    expect(stored.classes).toEqual(Array(6).fill('lv_power'));
    const graph = buildGraph(getElectrical(doc));
    expect(graph.edges.map((edge) => edge.id)).toEqual([0, 1, 2, 3, 4, 5].map((k) => `${stored.id}/s0/p${k}`));
    expect(doc.order.length).toBeGreaterThan(0);
    expect(electricalErrors(getElectrical(doc))).toEqual([]);
  });

  it('takes a class per way and refuses a wrong count, barriers, tiers, reducers and a start on another run', () => {
    const doc = withSpec(createEmptyDocument(), BANK_SPEC);
    const mixed = apply(
      doc,
      'route_containment',
      bankRoute({ segregation: undefined, classes: ['lv_power', 'control', 'lv_power', 'control', 'data', 'data'] }),
    );
    expect(run(mixed).classes[4]).toBe('data');
    expectRefusal(doc, 'route_containment', bankRoute({ segregation: undefined, classes: ['lv_power'] }), 'ELC_ROUTE_INVALID', 'type');
    expectRefusal(doc, 'route_containment', bankRoute({ barriers: [10] }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', bankRoute({ size: '9x9' }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', bankRoute({ tiers: { count: 2, pitchMm: 900 } }), 'ELC_TIERS_UNSUPPORTED');
    expectRefusal(
      doc,
      'route_containment',
      bankRoute({ legs: [{ direction: '+X', length: 4000, size: '2x3' }] }),
      'ELC_ROUTE_INVALID',
      'legs',
    );
    expectRefusal(doc, 'route_containment', bankRoute({ heightMm: 300 }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', bankRoute({ from: { run: 'crun-1', at: 100 } }), 'ELC_ROUTE_INVALID', 'from');
    expectRefusal(
      withSpec(createEmptyDocument(), { ...BANK_SPEC, types: ['reservation'] }),
      'route_containment',
      bankRoute(),
      'ELC_ROUTE_INVALID',
    );
  });

  it('rejects specs whose duct banks are inconsistent', () => {
    const empty = createEmptyDocument();
    const bad = (patch: Record<string, unknown>): void => {
      expectRefusal(empty, 'import_containment_spec', { spec: { ...BANK_SPEC, ...patch } }, 'ELC_SPEC_INVALID');
    };
    bad({ ductBanks: undefined });
    bad({ ductBanks: [{ name: 'a', rows: 1, columns: 1, conduitSize: 'C100', pitchMm: 200, coverMm: 75 }] });
    bad({ ductBanks: [{ name: 'a', rows: 2, columns: 2, conduitSize: 'zz', pitchMm: 200, coverMm: 75 }] });
    bad({ ductBanks: [{ name: 'a', rows: 2, columns: 2, conduitSize: 'C100', pitchMm: 100, coverMm: 75 }] });
    bad({
      ductBanks: [
        { name: 'a', rows: 2, columns: 2, conduitSize: 'C100', pitchMm: 200, coverMm: 75 },
        { name: 'a', rows: 2, columns: 3, conduitSize: 'C100', pitchMm: 200, coverMm: 75 },
      ],
    });
  });

  const cableRows = (count: number): Array<Record<string, unknown>> =>
    Array.from({ length: count }, (_, k) => ({
      tag: `C-${k + 1}`,
      odMm: 60,
      bendFactor: 6,
      segregation: 'lv_power',
      from: { point: [0, 0, -900] },
      to: { point: [10000, 0, -900] },
    }));
  const routed = (count: number): CadDocument =>
    apply(apply(bankDoc(), 'import_cable_list', { rows: cableRows(count) }), 'route_cables', { all: true });
  const waysOf = (doc: CadDocument): string[] => Object.values(getElectrical(doc).paths).map((path) => path.edgeIds.join(','));

  it('spreads same-class cables over the ways, least filled first, in tag order; no way is overfull while another fits', () => {
    const doc = routed(6);
    const ways = waysOf(doc);
    expect(new Set(ways).size).toBe(6);
    expect(ways).toEqual([0, 1, 2, 3, 4, 5].map((k) => `${run(doc).id}/s0/p${k}`));
    expect(check(doc).findings.filter((finding) => finding.code === 'ELC_CONDUIT_FILL')).toEqual([]);
    expect(waysOf(routed(6))).toEqual(ways);
  });

  it('reports ELC_CONDUIT_FILL only when every compatible way is over the limit (the 7th cable)', () => {
    const doc = routed(7);
    const findings = check(doc).findings.filter((finding) => finding.code === 'ELC_CONDUIT_FILL');
    expect(findings).toHaveLength(1);
    // two 60 mm cables in one 100 mm way: 2 x 60^2 / 100^2 = 72 % against the NEC 31 % limit of two conductors
    expect(findings[0]!.detail).toMatchObject({ cables: 2, innerDiameterMm: 100 });
    expect(findings[0]!.detail.fill).toBeCloseTo(0.72, 9);
    expect(new Set(waysOf(doc)).size).toBe(6);
  });

  it('keeps the stored paths of cables that are not re-routed when counting the load of a way', () => {
    let doc = apply(bankDoc(), 'import_cable_list', { rows: cableRows(2) });
    doc = apply(doc, 'route_cables', { cableIds: ['C-1'] });
    doc = apply(doc, 'route_cables', { cableIds: ['C-2'] });
    expect(new Set(waysOf(doc)).size).toBe(2);
  });

  it('refuses a cable class no way accepts and routes by the class of the way', () => {
    let doc = apply(
      withSpec(createEmptyDocument(), BANK_SPEC),
      'route_containment',
      bankRoute({ segregation: undefined, classes: ['control', 'control', 'control', 'control', 'control', 'control'] }),
    );
    doc = apply(doc, 'import_cable_list', {
      rows: [{ tag: 'P-1', odMm: 20, bendFactor: 6, segregation: 'hv', from: { point: [0, 0, -900] }, to: { point: [10000, 0, -900] } }],
    });
    const result = execute(doc, 'route_cables', { all: true });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('ELC_UNROUTABLE');
  });

  it('turns with the conduit bend radius and derives bodies that clash like any run', () => {
    const doc = apply(
      withSpec(createEmptyDocument(), BANK_SPEC),
      'route_containment',
      bankRoute({
        legs: [
          { direction: '+X', length: 5000 },
          { direction: '+Y', length: 5000 },
        ],
      }),
    );
    const stored = run(doc);
    expect(stored.entityIds.some((id) => id.includes('/bend-'))).toBe(true);
    const crossing = apply(doc, 'route_containment', {
      specId: 'DB',
      type: 'reservation',
      widthMm: 300,
      heightMm: 300,
      segregation: 'control',
      from: { point: [2000, -2000, -900] },
      legs: [{ direction: '+Y', length: 4000 }],
    });
    const clashes = data<{ clashes: unknown[] }>(crossing, 'check_clashes', {});
    expect(clashes.clashes.length).toBeGreaterThan(0);
  });

  it('is pure and refuses a duct bank on a run the spec no longer carries after the spec changes', () => {
    const fresh = withSpec(createEmptyDocument(), BANK_SPEC);
    expectPure(fresh, () => execute(fresh, 'route_containment', bankRoute()));
    const doc = bankDoc();
    const replaced = apply(doc, 'import_containment_spec', {
      spec: { ...BANK_SPEC, ductBanks: [{ ...BANK_SPEC.ductBanks[0], name: 'other' }] },
      replace: true,
    });
    expect(run(replaced).broken?.code).toBeDefined();
    expect(check(replaced).findings.some((finding) => finding.code === 'ELC_ROUTE_INVALID')).toBe(true);
  });
});

describe('duct bank quantities and exchange', () => {
  it('electrical_takeoff: conduit length = ways x length, concrete = net envelope area x length', () => {
    const takeoff = data<{ ductBanks: Array<Record<string, number | string>> }>(bankDoc(), 'electrical_takeoff', {});
    expect(takeoff.ductBanks).toHaveLength(1);
    const line = takeoff.ductBanks[0]!;
    expect(line).toMatchObject({ size: '2x3', runs: 1, ways: 6, lengthM: 10, conduitLengthM: 60 });
    expect(line.concreteM3).toBeCloseTo(((660 * 460 - (6 * Math.PI * 110 * 110) / 4) * 10000) / 1e9, 9);
  });

  it('quantity_takeoff carries the conduit and concrete lines', () => {
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(bankDoc(), 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key === 'ductBankConduit.2x3.m')?.quantity).toBeCloseTo(60, 6);
    expect(lines.find((line) => line.key === 'ductBankConcrete.2x3.m3')?.quantity).toBeGreaterThan(0);
  });

  it('export_ifc writes the bank as a cable carrier segment with its way count', () => {
    const result = data<{ ifc: string; electrical: { segmentCount: number } }>(bankDoc(), 'export_ifc', {});
    expect(result.electrical.segmentCount).toBe(1);
    expect(result.ifc).toMatch(/=IFCCABLECARRIERSEGMENT\(.*\.USERDEFINED\.\);/);
    expect(result.ifc).toContain("IFCPROPERTYSINGLEVALUE('Ways'");
    expect(result.ifc).toContain('IFCINTEGER(6)');
  });
});

describe('reserve_cableway', () => {
  const reserve = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    specId: 'LADDER-300',
    widthMm: 600,
    heightMm: 200,
    segregation: 'lv_power',
    from: [0, 0, 4000],
    legs: [{ direction: '+X', length: 10000 }],
    ...overrides,
  });
  const base = (): CadDocument => withSpec(createEmptyDocument());

  it('stores a free-size reservation run that cables route through, flagged until a tray is designed', () => {
    let doc = apply(base(), 'reserve_cableway', reserve());
    expect(run(doc)).toMatchObject({ type: 'reservation', widthMm: 600, heightMm: 200, classes: ['lv_power'] });
    expect(electricalErrors(getElectrical(doc))).toEqual([]);
    doc = apply(doc, 'import_cable_list', {
      rows: [
        { tag: 'R-1', odMm: 30, bendFactor: 6, segregation: 'lv_power', from: { point: [0, 0, 3000] }, to: { point: [10000, 0, 3000] } },
      ],
    });
    doc = apply(doc, 'route_cables', { all: true });
    const path = Object.values(getElectrical(doc).paths)[0]!;
    expect(path.runIds).toEqual([run(doc).id]);
    expect(check(doc).findings.map((finding) => finding.code)).toContain('ELC_RESERVATION_UNDESIGNED');
  });

  it('judges fill against width x height x the spec limit and keeps separation', () => {
    let doc = apply(base(), 'reserve_cableway', reserve({ widthMm: 100, heightMm: 100 }));
    const rows = ['A', 'B', 'C'].map((tag) => ({
      tag,
      odMm: 45,
      bendFactor: 6,
      segregation: 'lv_power',
      from: { point: [0, 0, 3000] },
      to: { point: [10000, 0, 3000] },
    }));
    doc = apply(apply(doc, 'import_cable_list', { rows }), 'route_cables', { all: true });
    const fill = check(doc).findings.find((finding) => finding.code === 'ELC_TRAY_FILL');
    expect(fill?.detail.fill).toBeCloseTo((3 * Math.PI * 45 * 45) / 4 / (100 * 100), 9);
  });

  it('refuses no size, a zero size, a missing spec, bad legs and the retired heightMm on a tray', () => {
    const doc = base();
    expectRefusal(doc, 'reserve_cableway', reserve({ heightMm: 0 }), 'ELC_ROUTE_INVALID', 'type');
    expectRefusal(doc, 'reserve_cableway', reserve({ widthMm: -1 }), 'ELC_ROUTE_INVALID', 'type');
    expectRefusal(doc, 'reserve_cableway', reserve({ specId: 'NOPE' }), 'ELC_SPEC_UNKNOWN');
    expectRefusal(doc, 'reserve_cableway', reserve({ legs: [{ direction: '+X', length: 0 }] }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', { ...reserve(), type: 'tray', from: { point: [0, 0, 0] } }, 'ELC_ROUTE_INVALID', 'type');
    expect(LADDER_SPEC.id).toBe('LADDER-300');
  });

  it('takes partitions by barriers and is pure', () => {
    const doc = apply(base(), 'reserve_cableway', reserve({ barriers: [300], segregation: undefined, classes: ['lv_power', 'control'] }));
    expect(run(doc).classes).toEqual(['lv_power', 'control']);
    const fresh = base();
    expectPure(fresh, () => execute(fresh, 'reserve_cableway', reserve()));
  });
});

describe('duct bank / reservation cannot be extended or branched', () => {
  it('refuses { run, end } and { run, at } for both types before any extension logic runs', () => {
    const doc = bankDoc();
    const id = run(doc).id;
    expectRefusal(doc, 'route_containment', bankRoute({ from: { run: id, end: 'end' } }), 'ELC_ROUTE_INVALID', 'from');
    expectRefusal(doc, 'route_containment', bankRoute({ from: { run: id, at: 100 } }), 'ELC_ROUTE_INVALID', 'from');
    const reserved = apply(withSpec(createEmptyDocument(), BANK_SPEC), 'reserve_cableway', {
      specId: 'DB',
      widthMm: 300,
      heightMm: 100,
      segregation: 'control',
      from: [0, 0, 3000],
      legs: [{ direction: '+X', length: 4000 }],
    });
    const rid = run(reserved).id;
    expectRefusal(
      reserved,
      'route_containment',
      {
        specId: 'DB',
        type: 'reservation',
        widthMm: 300,
        heightMm: 900,
        segregation: 'control',
        from: { run: rid, end: 'end' },
        legs: [{ direction: '+Y', length: 2000 }],
      },
      'ELC_ROUTE_INVALID',
      'from',
    );
    expect(getElectrical(reserved).runs[rid]?.heightMm).toBe(100);
  });
});
