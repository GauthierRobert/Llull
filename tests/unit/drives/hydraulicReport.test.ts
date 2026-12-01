/** hydraulicReport on hand-made traces (PHY-23 DRV-V1): the warnings, the missing-ledger / missing-aux fallbacks and the series. */
import { describe, expect, it } from 'vitest';
import type { ActuatorBlock, SimulationTrace } from '@core/dynamics/physicsEngine';
import type { HydraulicCylinder } from '@core/model/hydraulics';
import { HYD_AUX, type HydraulicRuntime } from '@dynamics/sim/hydraulic/block';
import { hydraulicReport } from '@dynamics/sim/hydraulic/report';

const cylinder = (extra: Partial<HydraulicCylinder> = {}): HydraulicCylinder => ({
  id: 'hc',
  joint: 'j',
  boreMm: 50,
  rodDiameterMm: 22,
  strokeMm: 100,
  initialExtensionMm: 0,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: 1e7,
  orificeAreaMm2: 10,
  dischargeCoefficient: 0.65,
  oilDensityKgM3: 850,
  bulkModulusPa: 1e9,
  deadVolumeCm3: 100,
  valve: { opening: 1 },
  source: { name: 'datasheet', grade: 'A' },
  ...extra,
});
const unsourced = (): HydraulicCylinder => {
  const { source: _source, ...rest } = cylinder();
  return rest;
};

const runtime = (extra: Partial<HydraulicCylinder> = {}, base: HydraulicCylinder = cylinder(extra)): HydraulicRuntime => ({
  cylinder: base,
  base: 0,
  leakM3sPerPa: 0,
  sealM3sPerPa: 0,
  checkCrackingPa: null,
  inletCoefficient: null,
  pumpMaxM3s: null,
  outletAreaM2: 1.6e-3,
  returnDeadVolumeM3: 1e-4,
  relief: null,
  drivenAreaM2: 1.9e-3,
  capAreaM2: 1.9e-3,
  strokeM: 0.1,
  deadVolumeM3: 1e-4,
  extensionSign: 1,
  valve: { kind: 'constant', opening: 1 },
  omega: 628.3,
});

function trace(slots: Partial<Record<keyof typeof HYD_AUX, number[]>>, withAux = true): SimulationTrace {
  const aux: Record<number, number[]> = {};
  for (const [name, values] of Object.entries(slots)) aux[HYD_AUX[name as keyof typeof HYD_AUX]] = values;
  return {
    times: [0, 0.1, 0.2],
    jointPosition: {},
    jointVelocity: {},
    bodyPosition: {},
    bodyOrientation: {},
    servoForce: {},
    ...(withAux ? { aux } : {}),
  } as unknown as SimulationTrace;
}

const layout: ActuatorBlock['ledgerLayout'] = [
  { element: 'hc', kind: 'hydraulic_input' },
  { element: 'hc', kind: 'orifice_loss' },
  { element: 'hc', kind: 'fluid_compression' },
];

describe('hydraulicReport', () => {
  it('a clean run: no warnings, peaks and finals, energy from the ledger, no series unless asked', () => {
    const t = {
      ...trace({
        pressure: [0, 5e6, 6e6],
        maxPressure: [0, 5e6, 6e6],
        flow: [0, 1e-4, 2e-4],
        force: [0, 1e3, 2e3],
        speed: [0, 0.1, 0.2],
        extension: [0, 0.01, 0.02],
        cavitated: [0, 0, 0],
        void: [0, 0, 0],
        leakageLossJ: [0, 0.5, 0.75],
        reliefLossJ: [0, 0.25, 0.5],
      }),
      ledger: [
        [0, 5, 10],
        [0, 1, 2],
        [0, 1, 1],
      ],
    } as SimulationTrace;
    const report = hydraulicReport([runtime()], layout, t, false);
    const data = report.cylinders['hc'];
    expect(report.warnings).toEqual([]);
    expect(data?.peak.pressurePa).toBe(6e6);
    expect(data?.final.extensionM).toBe(0.02);
    expect(data?.energy).toEqual({ supplyJ: 10, orificeLossJ: 2, compressionJ: 1, pistonWorkJ: 7, leakageLossJ: 0.75, reliefLossJ: 0.5 });
    expect(data?.series).toBeUndefined();
    expect(hydraulicReport([runtime()], layout, t, true).cylinders['hc']?.series?.outputPowerW).toEqual([0, 100, 400]);
  });

  it('a ledger without the aux trace gives no energy block (the loss split is unknown, not 0)', () => {
    const t = {
      ...trace({}, false),
      ledger: [
        [0, 5, 10],
        [0, 1, 2],
        [0, 1, 1],
      ],
    } as SimulationTrace;
    expect(hydraulicReport([runtime()], layout, t, false).cylinders['hc']?.energy).toBeNull();
  });

  it('a trace without aux or ledger reads as zeros and no energy', () => {
    const report = hydraulicReport([runtime()], layout, trace({}, false), true);
    expect(report.cylinders['hc']?.energy).toBeNull();
    expect(report.cylinders['hc']?.peak.pressurePa).toBe(0);
    expect(report.cylinders['hc']?.cavitatedSteps).toBe(0);
  });

  it('a layout without the cylinder entries gives no energy', () => {
    const t = { ...trace({}), ledger: [[1]] } as SimulationTrace;
    expect(hydraulicReport([runtime()], [], t, false).cylinders['hc']?.energy).toBeNull();
  });

  it('cavitation, stroke overtravel, overpressure and an unsourced / grade C source each warn by code', () => {
    const t = trace({ maxPressure: [0, 1.2e7, 1.2e7], extension: [0, 0.11, -0.01], cavitated: [0, 3, 5], void: [0, 2e-6, 1e-6] });
    const warnings = hydraulicReport([runtime({}, unsourced())], layout, t, false).warnings.join('|');
    for (const code of ['HYD_CAVITATION', 'HYD_STROKE_EXCEEDED', 'HYD_OVERPRESSURE', 'HYD_PARAM_UNSOURCED'])
      expect(warnings).toContain(code);
    expect(warnings).toContain('no source');
    const gradeC = hydraulicReport([runtime({ source: { name: 's', grade: 'C' } })], layout, trace({}), false);
    expect(gradeC.warnings.join('|')).toContain('grade C source');
  });

  it('a profile valve is named in the data', () => {
    const report = hydraulicReport([runtime({ valve: { profile: 'vo' } })], layout, trace({}), false);
    expect(report.cylinders['hc']?.valve).toBe('profile vo');
  });
});
