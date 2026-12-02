/** HVAC follow-up: fan curve interpolation, hvac_fan_point (VC-HVC-13), fan components (IfcFan) and jet_fan_count (VC-HVC-15). */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { curveProblem, evaluateCurve, monotoneCubic } from '@aec/systems/hvac/fan/curve';
import { fanOperatingPoint, fanProblem } from '@aec/systems/hvac/fan/operatingPoint';
import { getHvac } from '@aec/systems/hvac/model';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { ahuDoc, mainDoc, onlyRun } from './fixtures';

const HVC = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/systems/01-hvac/validation/data/expected_closed_forms.json'), 'utf8'),
) as Record<string, Record<string, number>>;

/** A falling fan curve through the VC-HVC-13 point (Q 2 m3/s, 1000 Pa). */
const CURVE = [
  { flowM3s: 0, pressurePa: 1600 },
  { flowM3s: 1, pressurePa: 1500 },
  { flowM3s: 2, pressurePa: 1000 },
  { flowM3s: 3, pressurePa: 300 },
  { flowM3s: 3.5, pressurePa: 0 },
];
const POWER = [
  { flowM3s: 0, powerW: 1500 },
  { flowM3s: 2, powerW: 3000 },
  { flowM3s: 3.5, powerW: 2400 },
];
const asPoints = (points: Array<{ flowM3s: number; pressurePa: number }>): [number, number][] =>
  points.map((point) => [point.flowM3s, point.pressurePa]);

describe('monotone cubic curve (Fritsch-Carlson)', () => {
  it('reproduces the points, stays monotone between them and keeps a flat part flat', () => {
    const curve = monotoneCubic(asPoints(CURVE));
    for (const point of CURVE) expect(evaluateCurve(curve, point.flowM3s)).toBeCloseTo(point.pressurePa, 9);
    let previous = Infinity;
    for (let q = 0; q <= 3.5; q += 0.01) {
      const value = evaluateCurve(curve, q);
      expect(value).toBeLessThanOrEqual(previous + 1e-9);
      previous = value;
    }
    const flat = monotoneCubic([
      [0, 500],
      [1, 500],
      [2, 100],
    ]);
    expect(evaluateCurve(flat, 0.5)).toBe(500);
    expect(evaluateCurve(flat, -1)).toBe(500);
    expect(evaluateCurve(flat, 9)).toBe(100);
    const hump = monotoneCubic([
      [0, 100],
      [1, 300],
      [2, 100],
      [3, 400],
    ]);
    expect(evaluateCurve(hump, 1)).toBeCloseTo(300, 9);
    expect(evaluateCurve(hump, 0.5)).toBeLessThanOrEqual(300);
    const steep = monotoneCubic([
      [0, 0],
      [0.001, 1000],
      [1, 1001],
    ]);
    expect(evaluateCurve(steep, 0.0005)).toBeLessThanOrEqual(1000 + 1e-9);
  });

  it('names a short, negative, non-finite or non-increasing table', () => {
    expect(curveProblem([[0, 1]], 3)).toContain('at least 3');
    expect(
      curveProblem(
        [
          [0, 1],
          [1, -1],
        ],
        2,
      ),
    ).toContain('>= 0');
    expect(
      curveProblem(
        [
          [0, 1],
          [Number.NaN, 1],
        ],
        2,
      ),
    ).toContain('finite');
    expect(
      curveProblem(
        [
          [0, 1],
          [0, 0],
        ],
        2,
      ),
    ).toContain('strictly increasing');
    expect(
      curveProblem(
        [
          [0, 1],
          [1, 0],
        ],
        2,
      ),
    ).toBeNull();
  });
});

describe('fan operating point (VC-HVC-13)', () => {
  const fan = { curve: asPoints(CURVE), powerCurve: POWER.map((point) => [point.flowM3s, point.powerW] as [number, number]) };
  const vc = HVC['VC-HVC-13'] as Record<string, number>;
  const k = vc['systemK'] as number;

  it('meets K Q^2 at the design point (Q 2, 1000 Pa); the speed ratio 0.8 follows the affinity laws (Q 1.6, 640 Pa, P x 0.512)', () => {
    const base = fanOperatingPoint(fan, k, 1);
    expect(base).toMatchObject({ ok: true });
    const point = (base as { point: { flowM3s: number; pressurePa: number; shaftPowerW: number; sfpWPerM3s: number } }).point;
    expect(point.flowM3s).toBeCloseTo(vc['q'] as number, 9);
    expect(point.pressurePa).toBeCloseTo(vc['dp'] as number, 6);
    expect(point.shaftPowerW).toBeCloseTo(3000, 6);
    expect(point.sfpWPerM3s).toBeCloseTo(1500, 6);
    const slow = (fanOperatingPoint(fan, k, 0.8) as { point: { flowM3s: number; pressurePa: number; shaftPowerW: number } }).point;
    expect(slow.flowM3s).toBeCloseTo(vc['q80'] as number, 9);
    expect(slow.pressurePa).toBeCloseTo(vc['dp80'] as number, 6);
    expect(slow.shaftPowerW / point.shaftPowerW).toBeCloseTo(vc['power'] as number, 9);
  });

  it('efficiency gives P = Q dp / eta; no power data gives none', () => {
    const efficient = fanOperatingPoint({ curve: fan.curve, efficiency: 0.6 }, k, 1);
    expect((efficient as { point: { shaftPowerW: number } }).point.shaftPowerW).toBeCloseTo((2 * 1000) / 0.6, 4);
    expect((fanOperatingPoint({ curve: fan.curve }, k, 1) as { point: { shaftPowerW: null; sfpWPerM3s: null } }).point).toMatchObject({
      shaftPowerW: null,
      sfpWPerM3s: null,
    });
  });

  it('refuses a stalled system, a fan beyond its table and a power curve that does not cover the flow', () => {
    const raised = {
      curve: [
        [1, 1500],
        [2, 1000],
        [3, 300],
      ] as [number, number][],
    };
    expect(fanOperatingPoint(raised, 5000, 1)).toMatchObject({ ok: false, reason: expect.stringContaining('stalled') });
    const strongCurve = {
      curve: [
        [0, 5000],
        [1, 4000],
        [2, 3000],
      ] as [number, number][],
    };
    expect(fanOperatingPoint(strongCurve, 1, 1)).toMatchObject({ ok: false, reason: expect.stringContaining('free delivery') });
    const short = {
      curve: fan.curve,
      powerCurve: [
        [0, 100],
        [1, 200],
      ] as [number, number][],
    };
    expect(fanOperatingPoint(short, k, 1)).toMatchObject({ ok: false, reason: expect.stringContaining('power curve') });
  });

  it('fanProblem names every bad table', () => {
    expect(fanProblem(fan)).toBeNull();
    expect(
      fanProblem({
        curve: [
          [0, 1],
          [1, 0],
        ],
      }),
    ).toContain('at least 3');
    expect(
      fanProblem({
        curve: [
          [0, 100],
          [1, 200],
          [2, 50],
        ],
      }),
    ).toContain('must not rise');
    expect(
      fanProblem({
        curve: [
          [0, 100],
          [1, 100],
          [2, 100],
        ],
      }),
    ).toContain('must fall');
    expect(fanProblem({ curve: fan.curve, powerCurve: [[0, 1]] })).toContain('powerCurve');
    expect(fanProblem({ curve: fan.curve, powerCurve: fan.powerCurve, efficiency: 0.5 })).toContain('not both');
    expect(fanProblem({ curve: fan.curve, efficiency: 1.5 })).toContain('efficiency');
  });
});

/** A sized 400 main with an end diffuser (1 m3/s, 25 Pa): the index drop is the friction + two elbows + the terminal. */
function systemDoc(flow = 1): CadDocument {
  const doc = mainDoc({ diameterMm: 400 });
  return apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: flow, pressureDropPa: 25 });
}

describe('hvac_fan_point', () => {
  type PointData = {
    designPoint: { flowM3s: number; pressurePa: number; indexPa: number; externalStaticPa: number };
    systemK: number;
    operatingPoint: { flowM3s: number; pressurePa: number; shaftPowerW: number | null; sfpWPerM3s: number | null };
    flowToDesign: number;
  };

  it('builds K from the index path drop and crosses the fan curve; the point sits on K Q^2 and the fan curve', () => {
    const doc = systemDoc();
    const drop = data<{ indexPa: number }>(doc, 'hvac_pressure_drop', { systemId: 'SA-1' });
    const result = data<PointData>(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE, powerCurve: POWER });
    expect(result.designPoint.indexPa).toBeCloseTo(drop.indexPa, 9);
    expect(result.systemK).toBeCloseTo(drop.indexPa / 1, 9);
    const { flowM3s, pressurePa } = result.operatingPoint;
    expect(pressurePa).toBeCloseTo(result.systemK * flowM3s * flowM3s, 6);
    const curve = monotoneCubic(asPoints(CURVE));
    expect(pressurePa).toBeCloseTo(evaluateCurve(curve, flowM3s), 6);
    expect(result.flowToDesign).toBeCloseTo(flowM3s, 9);
    expect(result.operatingPoint.sfpWPerM3s).toBeCloseTo((result.operatingPoint.shaftPowerW as number) / flowM3s, 6);
  });

  it('external static pressure raises K; speed ratio scales the point by the affinity laws', () => {
    const doc = systemDoc();
    const plain = data<PointData>(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE });
    const external = data<PointData>(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE, externalStaticPa: 200 });
    expect(external.designPoint.pressurePa).toBeCloseTo(plain.designPoint.pressurePa + 200, 9);
    expect(external.operatingPoint.flowM3s).toBeLessThan(plain.operatingPoint.flowM3s);
    expect(plain.operatingPoint.shaftPowerW).toBeNull();
    const slow = data<PointData>(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE, speedRatio: 0.9 });
    expect(slow.operatingPoint.flowM3s).toBeLessThan(plain.operatingPoint.flowM3s);
    expect(slow.operatingPoint.pressurePa).toBeCloseTo(
      plain.operatingPoint.pressurePa * (slow.operatingPoint.flowM3s / plain.operatingPoint.flowM3s) ** 2,
      6,
    );
  });

  it('refuses the index path of an unsized or incomplete system, no flow, bad tables and a missing curve', () => {
    const point = (doc: CadDocument, params: Record<string, unknown>, code: string): void => {
      expectRefusal(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE, ...params }, code);
    };
    const auto = mainDoc('auto');
    point(
      apply(auto, 'add_air_terminal', { runId: onlyRun(auto).id, port: 'end', type: 'grille', designFlowM3s: 1, pressureDropPa: 5 }),
      {},
      'HVC_PATH_INCOMPLETE',
    );
    const noLoss = mainDoc({ diameterMm: 400 });
    point(
      apply(noLoss, 'add_air_terminal', { runId: onlyRun(noLoss).id, port: 'end', type: 'grille', designFlowM3s: 1 }),
      {},
      'HVC_PATH_INCOMPLETE',
    );
    point(mainDoc({ diameterMm: 400 }), {}, 'HVC_NO_FLOW');
    point(systemDoc(), { systemId: 'NOPE' }, 'HVC_SYSTEM_UNKNOWN');
    point(systemDoc(), { curve: CURVE.slice(0, 2) }, 'HVC_FAN_INVALID');
    point(systemDoc(), { curve: undefined }, 'HVC_FAN_INVALID');
    point(systemDoc(), { fanId: 'x' }, 'HVC_FAN_INVALID');
    point(systemDoc(), { efficiency: 0.5, powerCurve: POWER }, 'HVC_FAN_INVALID');
    point(systemDoc(), { speedRatio: 0 }, 'HVC_FAN_INVALID');
    point(systemDoc(), { externalStaticPa: -1 }, 'HVC_FAN_INVALID');
    const raised = [
      { flowM3s: 0.5, pressurePa: 100 },
      { flowM3s: 1, pressurePa: 50 },
      { flowM3s: 1.5, pressurePa: 10 },
    ];
    point(systemDoc(), { curve: raised, externalStaticPa: 1e6 }, 'HVC_FAN_NO_POINT');
    const strong = [
      { flowM3s: 0, pressurePa: 5000 },
      { flowM3s: 1, pressurePa: 4000 },
      { flowM3s: 2, pressurePa: 3000 },
    ];
    point(systemDoc(), { curve: strong }, 'HVC_FAN_NO_POINT');
  });

  it('is read-only and pure', () => {
    const doc = systemDoc();
    const result = ok(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE });
    expect(result.document).toBe(doc);
    expect(result.summary).toContain('operating point');
    expectPure(doc, () => execute(doc, 'hvac_fan_point', { systemId: 'SA-1', curve: CURVE }));
  });
});

describe('fan component (IfcFan)', () => {
  const insertFan = (doc: CadDocument, extra: Record<string, unknown> = {}): CadDocument =>
    apply(doc, 'insert_duct_component', {
      runId: onlyRun(doc).id,
      at: { leg: 0, distance: 1500 },
      type: 'fan',
      fan: { curve: CURVE, powerCurve: POWER, source: 'maker data sheet (test)' },
      ...extra,
    });

  it('stores the curve, adds no path loss and no HVC_LOSS_UNKNOWN, and feeds hvac_fan_point fanId', () => {
    const base = systemDoc();
    const doc = insertFan(base);
    const fan = Object.values(getHvac(doc).components)[0];
    expect(fan).toMatchObject({ type: 'fan', fan: { curve: asPoints(CURVE), powerCurve: POWER.map((p) => [p.flowM3s, p.powerW]) } });
    expect(fan?.loss).toBeUndefined();
    const before = data<{ indexPa: number }>(base, 'hvac_pressure_drop', { systemId: 'SA-1' }).indexPa;
    expect(data<{ indexPa: number; unknownLosses: number }>(doc, 'hvac_pressure_drop', { systemId: 'SA-1' })).toMatchObject({
      indexPa: before,
      unknownLosses: 0,
    });
    const check = data<{ findings: Array<{ code: string }> }>(doc, 'check_hvac', {});
    expect(check.findings.map((finding) => finding.code)).not.toContain('HVC_LOSS_UNKNOWN');
    const byId = data<{ operatingPoint: { flowM3s: number } }>(doc, 'hvac_fan_point', { systemId: 'SA-1', fanId: fan?.id });
    const byCurve = data<{ operatingPoint: { flowM3s: number } }>(doc, 'hvac_fan_point', {
      systemId: 'SA-1',
      curve: CURVE,
      powerCurve: POWER,
    });
    expect(byId.operatingPoint.flowM3s).toBeCloseTo(byCurve.operatingPoint.flowM3s, 12);
    expect(
      data<{ counts: { components: number }; componentsByType: Record<string, number> }>(doc, 'hvac_takeoff', {}).componentsByType['fan'],
    ).toBe(1);
  });

  it('exports an IfcFan and round-trips through a saved file; the slice validator ties fan data to fan components', () => {
    const doc = insertFan(systemDoc());
    expect((execute(doc, 'export_ifc', {}).data as { ifc: string }).ifc).toContain('IFCFAN(');
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(getHvac(loaded)).toEqual(getHvac(doc));
    const good = getHvac(doc);
    expect(hvacErrors(good)).toEqual([]);
    const fan = Object.values(good.components)[0] as { id: string };
    expect(hvacErrors({ ...good, components: { ...good.components, [fan.id]: { ...fan, type: 'filter' } } })[0]).toContain('fan data');
    expect(
      hvacErrors({ ...good, components: { ...good.components, [fan.id]: { ...fan, fan: { curve: [[0, 1]] } } } }).length,
    ).toBeGreaterThan(0);
  });

  it('refuses fan data on another type, a fan without data, a bad curve and a fan with a loss', () => {
    const doc = systemDoc();
    const run = onlyRun(doc).id;
    const at = { leg: 0, distance: 1500 };
    expectRefusal(doc, 'insert_duct_component', { runId: run, at, type: 'fan' }, 'HVC_FAN_INVALID', 'fan');
    expectRefusal(doc, 'insert_duct_component', { runId: run, at, type: 'filter', fan: { curve: CURVE } }, 'HVC_FAN_INVALID', 'fan');
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at, type: 'fan', fan: { curve: CURVE.slice(0, 2) } },
      'HVC_FAN_INVALID',
      'fan',
    );
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at, type: 'fan', fan: { curve: CURVE }, lossCoefficient: 1 },
      'HVC_FAN_INVALID',
    );
  });

  it('refuses a fan of another system or an unknown fan id in hvac_fan_point', () => {
    const doc = insertFan(systemDoc());
    const other = apply(doc, 'create_hvac_system', { id: 'EX-1', type: 'exhaust' });
    const fan = Object.values(getHvac(doc).components)[0]?.id;
    expectRefusal(other, 'hvac_fan_point', { systemId: 'EX-1', fanId: fan }, 'HVC_FAN_INVALID', 'fanId');
    expectRefusal(doc, 'hvac_fan_point', { systemId: 'SA-1', fanId: 'nope' }, 'HVC_RUN_UNKNOWN', 'fanId');
  });
});

describe('jet_fan_count (VC-HVC-15)', () => {
  const vc = HVC['VC-HVC-15'] as Record<string, number>;
  it('count = ceil(T / (t k)): 9000 N, 1200 N fans, k 0.8 -> 10', () => {
    const result = ok(ahuDoc(), 'jet_fan_count', {
      requiredThrustN: vc['requiredThrustN'],
      fanThrustN: vc['fanThrustN'],
      installationFactor: vc['installationFactor'],
    });
    expect(result.data).toMatchObject({ fans: vc['fans'], installedThrustN: 9600 });
    expect(result.document.entities).toEqual(ahuDoc().entities);
  });

  it('an exact ratio does not round up; k = 1 is allowed', () => {
    expect(
      (ok(ahuDoc(), 'jet_fan_count', { requiredThrustN: 4800, fanThrustN: 1200, installationFactor: 1 }).data as { fans: number }).fans,
    ).toBe(4);
    expect(
      (ok(ahuDoc(), 'jet_fan_count', { requiredThrustN: 4801, fanThrustN: 1200, installationFactor: 1 }).data as { fans: number }).fans,
    ).toBe(5);
  });

  it('refuses non-positive thrusts and an installation factor outside (0, 1]', () => {
    for (const params of [
      { requiredThrustN: 0, fanThrustN: 1200, installationFactor: 0.8 },
      { requiredThrustN: 9000, fanThrustN: -1, installationFactor: 0.8 },
      { requiredThrustN: 9000, fanThrustN: 1200, installationFactor: 0 },
      { requiredThrustN: 9000, fanThrustN: 1200, installationFactor: 1.2 },
    ])
      expectRefusal(ahuDoc(), 'jet_fan_count', params, 'HVC_FAN_INVALID');
  });
});
