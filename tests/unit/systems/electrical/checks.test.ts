/** S3P-M3: check_electrical against the closed forms VC-S3P-06 (conduit fill), 07 (tray fill), 08 (bend radius, 360 degree rule); schedules and takeoff. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { conduitFill, trayFill } from '@aec/systems/electrical/checks/fill';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { CONDUIT_SPEC, LADDER_SPEC, cableParams, check, equipmentDoc, routedDoc, trayDoc, withSpec } from './fixtures';

type Forms = Record<string, Record<string, Record<string, unknown>>>;
const forms = (
  JSON.parse(
    readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
  ) as Forms
)['raceway']!;

const many = (prefix: string, count: number, odMm: number, extra: Record<string, unknown> = {}): Array<Record<string, unknown>> =>
  Array.from({ length: count }, (_, k) => ({ ...cableParams(`${prefix}-${k + 1}`, odMm, 8), from: 'MCC-1', to: 'PM-101', ...extra }));

describe('VC-S3P-06 conduit fill (NEC Ch.9 Table 1)', () => {
  const closed = forms['VC-S3P-06']!;
  const cases: Array<[string, number[], string]> = [
    ['three8mm', [8, 8, 8], '0.4'],
    ['two12mm', [12, 12], '0.31'],
    ['one18mm', [18], '0.53'],
  ];

  it.each(cases)('%s: fill and limit from the closed form, in the function and in check_electrical', (key, ods) => {
    const expected = closed[key] as { fill: number; limit: number; pass: boolean };
    expect(conduitFill(ods, closed['conduitInnerDiameterMm'] as number)).toBeCloseTo(expected.fill, 4);
    let doc = withSpec(equipmentDoc(), CONDUIT_SPEC);
    doc = apply(doc, 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '1',
      segregation: 'lv_power',
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 5000 }],
    });
    doc = apply(doc, 'import_cable_list', {
      rows: ods.map((od, k) => ({ ...cableParams(`K-${k}`, od, 1), from: [0, 0, 500], to: [5000, 0, 500] })),
    });
    doc = apply(doc, 'route_cables', { all: true });
    const findings = check(doc).findings.filter((finding) => finding.code === 'ELC_CONDUIT_FILL');
    expect(findings.length === 0).toBe(expected.pass);
    if (!expected.pass) expect(findings[0]?.detail).toMatchObject({ limit: expected.limit });
  });
});

describe('VC-S3P-07 tray fill against the project limit', () => {
  const closed = forms['VC-S3P-07']!;

  it('closed forms: 20 x 20 mm = 0.2094 passes, 60 x 20 mm = 0.6283 fails the 0.40 limit', () => {
    const ods = (n: number): number[] => Array.from({ length: n }, () => 20);
    expect(trayFill(ods(20), 300, 100)).toBeCloseTo((closed['twentyCables20mm'] as { fill: number }).fill, 4);
    expect(trayFill(ods(60), 300, 100)).toBeCloseTo((closed['sixtyCables20mm'] as { fill: number }).fill, 4);
  });

  it('check_electrical: no finding at 20 cables, ELC_TRAY_FILL per overfull leg at 60 with the fill and the rule source', () => {
    const twenty = apply(apply(trayDoc(), 'import_cable_list', { rows: many('F', 20, 20) }), 'route_cables', { all: true });
    expect(check(twenty).counts.byCode['ELC_TRAY_FILL']).toBeUndefined();
    const sixty = apply(apply(trayDoc(), 'import_cable_list', { rows: many('F', 60, 20) }), 'route_cables', { all: true });
    const report = check(sixty);
    expect(report.counts.byCode['ELC_TRAY_FILL']).toBe(2);
    expect(report.findings.find((finding) => finding.code === 'ELC_TRAY_FILL')?.detail['fill']).toBeCloseTo(0.6283, 4);
    const finding = ok(sixty, 'check_electrical', {}).data as { findings: Array<{ rule?: { source: string } }> };
    expect(finding.findings[0]?.rule?.source).toContain('project design basis');
  });

  it('divides the partition width, not the run width, when a run has barriers', () => {
    let doc = withSpec(equipmentDoc());
    doc = apply(doc, 'route_containment', {
      specId: 'LADDER-300',
      type: 'ladder',
      widthMm: 300,
      barriers: [100],
      classes: ['lv_power', 'control'],
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 5000 }],
    });
    doc = apply(doc, 'import_cable_list', { rows: many('B', 16, 20, { segregation: 'lv_power', from: [0, 0, 500], to: [5000, 0, 500] }) });
    doc = apply(doc, 'route_cables', { all: true });
    const finding = check(doc).findings.find((candidate) => candidate.code === 'ELC_TRAY_FILL');
    expect(finding?.detail['widthMm']).toBe(100);
    expect(finding?.detail['fill']).toBeCloseTo((16 * Math.PI * 100) / (100 * 100), 3);
  });

  it('a spec without a fill limit or still a draft is ELC_SPEC_UNVERIFIED, never a default limit', () => {
    const noLimit = { ...LADDER_SPEC, fillLimit: undefined, fillLimitSource: undefined, id: 'NOLIMIT', status: 'draft' };
    let doc = withSpec(equipmentDoc(), noLimit);
    doc = apply(doc, 'route_containment', {
      specId: 'NOLIMIT',
      type: 'ladder',
      widthMm: 300,
      segregation: 'lv_power',
      from: { point: [0, 0, 4000] },
      legs: [
        { direction: '+X', length: 5000 },
        { direction: '+Y', length: 5000 },
      ],
    });
    doc = apply(
      apply(doc, 'import_cable_list', { rows: many('N', 60, 20, { from: [0, 0, 500], to: [5000, 5000, 500] }) }),
      'route_cables',
      { all: true },
    );
    const report = check(doc);
    expect(report.counts.byCode['ELC_TRAY_FILL']).toBeUndefined();
    expect(report.counts.byCode['ELC_SPEC_UNVERIFIED']).toBe(2);
    expect(report.findings.map((finding) => finding.detail['missing'])).toEqual(expect.arrayContaining(['fillLimit', 'approval']));
  });
});

describe('VC-S3P-08 bend radius and the 360 degree conduit rule', () => {
  const closed = forms['VC-S3P-08']!;

  it('30 mm x 12 = 360 mm exceeds the 300 mm tray bend: one ELC_BEND_RADIUS naming both radii; the 20 mm x 8 cables pass', () => {
    expect((closed['cableOdMm'] as number) * (closed['bendFactor'] as number)).toBe(closed['minimumBendRadiusMm']);
    const report = check(routedDoc());
    expect(report.counts.byCode['ELC_BEND_RADIUS']).toBe(1);
    expect(report.findings[0]?.detail).toMatchObject({ requiredMm: 360, availableMm: 300 });
    const small = apply(apply(trayDoc(), 'import_cable_list', { rows: many('S', 3, 20) }), 'route_cables', { all: true });
    expect(check(small).counts.byCode['ELC_BEND_RADIUS']).toBeUndefined();
  });

  const conduit = (legs: unknown[]): CadDocument =>
    apply(withSpec(equipmentDoc(), CONDUIT_SPEC), 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '1',
      segregation: 'lv_power',
      from: { point: [0, 0, 4000] },
      legs,
    });
  const square = [
    { direction: '+X', length: 2000 },
    { direction: '+Y', length: 2000 },
    { direction: '-X', length: 2000 },
    { direction: '-Y', length: 2000 },
    { direction: '+X', length: 2000 },
  ];

  it('4 x 90 = 360 degrees is allowed, 4 x 90 + 45 = 405 is ELC_CONDUIT_BENDS with the NEC rule', () => {
    const limit = closed['conduitBendsDeg'] as { limitDeg: number; fourNinety: number; fourNinetyPlus45: number };
    expect(check(conduit(square)).counts.byCode['ELC_CONDUIT_BENDS']).toBeUndefined();
    const over = check(conduit([...square, { direction: [1, 1, 0], length: 2000 }]));
    expect(over.counts.byCode['ELC_CONDUIT_BENDS']).toBe(1);
    expect(over.findings[0]?.detail).toMatchObject({ limitDeg: limit.limitDeg });
    expect(over.findings[0]?.detail['totalDeg']).toBeCloseTo(limit.fourNinetyPlus45, 6);
  });
});

describe('separation, unrouted and broken runs', () => {
  it('reports cables without a route and cables in a run of another class', () => {
    const doc = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('X-1')] });
    expect(check(doc).counts.byCode).toEqual({ ELC_UNROUTED: 1 });
    const routed = routedDoc();
    const electrical = getElectrical(routed);
    const id = electrical.cableOrder[0]!;
    const mixed: CadDocument = {
      ...routed,
      systems: {
        ...routed.systems,
        electrical: { ...electrical, cables: { ...electrical.cables, [id]: { ...electrical.cables[id]!, segregation: 'data' } } },
      },
    };
    expect(check(mixed).counts.byCode['ELC_SEPARATION']).toBe(2);
  });

  it('reports a run that does not derive with its refusal code', () => {
    const doc = routedDoc();
    const broken = apply(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, horizontalBendRadiusMm: undefined }, replace: true });
    expect(check(broken).counts.byCode['ELC_NO_FITTING']).toBeGreaterThanOrEqual(1);
  });

  it('is pure and read-only', () => {
    const doc = routedDoc();
    expectPure(doc, () => execute(doc, 'check_electrical', {}));
    expect(execute(doc, 'check_electrical', {}).document).toBe(doc);
  });
});

describe('cable_schedule and electrical_takeoff', () => {
  it('VC-S3P-09: schedule length (41500 + 2 x 1500) / 1000 = 44.5 m with from, to, class and runs', () => {
    const closed = forms['VC-S3P-09']!;
    const result = data<{ rows: Array<Record<string, unknown>>; totalScheduleLengthM: number }>(routedDoc(), 'cable_schedule', {
      allowanceMm: closed['terminationAllowanceMmEachEnd'],
    });
    expect(result.rows[0]).toMatchObject({
      tag: 'C-101',
      from: 'MCC-1',
      to: 'PM-101',
      class: 'lv_power',
      routedLengthMm: 41500,
      scheduleLengthM: closed['scheduleLengthM'],
      broken: false,
    });
    expect(result.totalScheduleLengthM).toBeCloseTo(44.5, 9);
  });

  it('lists unrouted cables with null lengths and refuses a negative allowance as a no-op', () => {
    const doc = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('U-1')] });
    const rows = data<{ rows: Array<{ routedLengthMm: number | null; scheduleLengthM: number | null }> }>(doc, 'cable_schedule', {
      allowanceMm: 0,
    }).rows;
    expect(rows[0]).toMatchObject({ routedLengthMm: null, scheduleLengthM: null });
    const result = execute(doc, 'cable_schedule', { allowanceMm: -1 });
    expect(result.data).toBeUndefined();
    expect(result.document).toBe(doc);
  });

  it('takeoff: containment length by type and size, bends by angle, cable length by type and OD', () => {
    const doc = apply(routedDoc(), 'import_cable_list', { rows: [{ ...cableParams('C-102', 20, 8), type: 'XLPE' }] });
    const takeoff = data<{
      containment: Array<Record<string, unknown>>;
      fittings: Array<Record<string, unknown>>;
      cables: Array<Record<string, unknown>>;
    }>(doc, 'electrical_takeoff', {});
    expect(takeoff.containment).toEqual([{ type: 'ladder', size: '300 mm', runs: 1, barriers: 0, lengthM: 35 }]);
    expect(takeoff.fittings).toEqual([{ kind: 'bend', type: 'ladder', angleDeg: 90, count: 1 }]);
    expect(takeoff.cables).toEqual([
      { type: '', odMm: 30, count: 1, unrouted: 0, lengthM: 41.5 },
      { type: 'XLPE', odMm: 20, count: 1, unrouted: 1, lengthM: 0 },
    ]);
    const conduit = apply(withSpec(equipmentDoc(), CONDUIT_SPEC), 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '1',
      segregation: 'lv_power',
      from: { point: [0, 0, 4000] },
      legs: [{ direction: '+X', length: 2000 }],
    });
    expect(data<{ containment: Array<{ size: string }> }>(conduit, 'electrical_takeoff', {}).containment[0]?.size).toBe('1');
    expectPure(doc, () => execute(doc, 'electrical_takeoff', {}));
  });
});
