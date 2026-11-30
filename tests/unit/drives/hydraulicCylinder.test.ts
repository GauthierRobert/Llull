/** Hydraulic cylinder (PHY-23 FR-DRV-07, VC-DRV-28): the meter-in steady state against the generator values, power balance, stall, retraction, the chamber transient. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { circleArea, linearised, orificeFlow, steadyState, stepResponse, type HydraulicSpec } from '@dynamics/sim/hydraulic/hydraulicLaws';
import { section } from './fixtures';

interface Reference {
  supplyPa: number;
  boreM: number;
  cd: number;
  valveAreaM2: number;
  densityKgM3: number;
  loadN: number;
  capPressurePa: number;
  flowM3S: number;
  speedMS: number;
}
const reference = section<Reference>('hydraulic');
const doc = createEmptyDocument();
const base = {
  boreMm: reference.boreM * 1000,
  supplyPressurePa: reference.supplyPa,
  orificeAreaMm2: reference.valveAreaM2 * 1e6,
  dischargeCoefficient: reference.cd,
  oilDensityKgM3: reference.densityKgM3,
  loadN: reference.loadN,
};
const spec: HydraulicSpec = {
  boreM: reference.boreM,
  rodM: 0.022,
  supplyPa: reference.supplyPa,
  orificeM2: reference.valveAreaM2,
  dischargeCoefficient: reference.cd,
  densityKgM3: reference.densityKgM3,
  loadN: reference.loadN,
  direction: 'extend',
};
const dataOf = (params: Record<string, unknown>): Record<string, number | boolean | Record<string, number | null>> =>
  execute(doc, 'size_hydraulic_cylinder', params).data as Record<string, number | boolean | Record<string, number | null>>;

describe('steady state (VC-DRV-28)', () => {
  it('bore 50 mm, 10 MPa, 2 mm² orifice, Cd 0.62, 850 kg/m³, 5 kN: 0.083633 m/s at 2.5465 MPa within 1 %', () => {
    const data = dataOf(base);
    expect(Math.abs((data['speedMS'] as number) / reference.speedMS - 1)).toBeLessThan(0.01);
    expect(Math.abs((data['pressurePa'] as number) / reference.capPressurePa - 1)).toBeLessThan(0.01);
    expect(Math.abs((data['flowM3s'] as number) / reference.flowM3S - 1)).toBeLessThan(0.01);
    expect(data['stalled']).toBe(false);
  });

  it('the power balance closes: supply power = load power + orifice throttling loss, and the largest force is supply x area', () => {
    const data = dataOf({ ...base, strokeMm: 200 });
    expect((data['hydraulicPowerW'] as number) - (data['loadPowerW'] as number)).toBeCloseTo(data['throttlingLossW'] as number, 9);
    expect(data['hydraulicPowerW']).toBeCloseTo(reference.supplyPa * reference.flowM3S, 3);
    expect(data['maxForceN']).toBeCloseTo(reference.supplyPa * circleArea(reference.boreM), 6);
    expect(data['strokeTimeS']).toBeCloseTo(0.2 / reference.speedMS, 4);
    expect(data['efficiency']).toBeCloseTo(reference.capPressurePa / reference.supplyPa, 4);
  });

  it('a load at the supply force stalls the cylinder; no load runs at the orifice-limited speed', () => {
    const stalled = execute(doc, 'size_hydraulic_cylinder', { ...base, loadN: reference.supplyPa * circleArea(reference.boreM) });
    expect(stalled.summary).toMatch(/STALLED/);
    expect(stalled.data).toMatchObject({ stalled: true, speedMS: 0, flowM3s: 0, efficiency: 0 });
    const free = dataOf({ ...base, loadN: 0 });
    expect(free['speedMS']).toBeCloseTo(
      (reference.cd * reference.valveAreaM2 * Math.sqrt((2 * reference.supplyPa) / reference.densityKgM3)) / circleArea(reference.boreM),
      9,
    );
  });

  it('retraction acts on the annulus (bore minus rod): faster at the same orifice, higher pressure', () => {
    const extend = dataOf({ ...base, rodDiameterMm: 22 });
    const retract = dataOf({ ...base, rodDiameterMm: 22, direction: 'retract' });
    const annulus = circleArea(0.05) - circleArea(0.022);
    expect(retract['drivenAreaM2']).toBeCloseTo(annulus, 12);
    expect(retract['pressurePa']).toBeCloseTo(reference.loadN / annulus, 3);
    expect((retract['pressurePa'] as number) > (extend['pressurePa'] as number)).toBe(true);
  });

  it('an orifice flow with the chamber above the supply is zero', () => {
    expect(orificeFlow(spec, -1)).toBe(0);
    expect(steadyState({ ...spec, rodM: 0 }).speedMS).toBeCloseTo(reference.speedMS, 9);
  });
});

describe('compressible chamber', () => {
  const chamber = { bulkModulusPa: 1.2e9, volumeM3: 3e-4, massKg: 120 };

  it('natural frequency sqrt(beta A² / (V m)) and the orifice damping ratio follow the linearised closed form', () => {
    const modes = linearised(spec, chamber);
    const area = circleArea(0.05);
    expect(modes?.omega).toBeCloseTo(Math.sqrt((1.2e9 * area * area) / (3e-4 * 120)), 6);
    const gain = (0.62 * 2e-6) / Math.sqrt(2 * 850 * (1e7 - reference.capPressurePa));
    expect(modes?.zeta).toBeCloseTo((gain / (2 * area)) * Math.sqrt((1.2e9 * 120) / 3e-4), 9);
    expect(linearised({ ...spec, loadN: 1e9 }, chamber)).toBeNull();
  });

  it('the transient from rest settles at the steady speed within 0.5 % with a finite rise time', () => {
    const data = dataOf({ ...base, bulkModulusPa: 1.2e9, chamberVolumeCm3: 300, movingMassKg: 120 }) as { chamber: Record<string, number> };
    expect(Math.abs((data.chamber['finalSpeedMS'] ?? 0) / reference.speedMS - 1)).toBeLessThan(0.005);
    expect(data.chamber['riseTimeS'] ?? Number.NaN).toBeGreaterThan(0);
    expect(data.chamber['riseTimeS'] ?? Number.NaN).toBeLessThan(data.chamber['horizonS'] ?? 0);
    expect(data.chamber['naturalFrequencyHz']).toBeGreaterThan(10);
  });

  it('a stiff light chamber overshoots less than a soft heavy one never settles within a short horizon', () => {
    const quick = stepResponse(spec, chamber, 0.5);
    expect(quick.riseTimeS).not.toBeNull();
    const never = stepResponse(spec, { bulkModulusPa: 1e6, volumeM3: 1e-2, massKg: 1e4 }, 0.01);
    expect(never.riseTimeS).toBeNull();
    expect(stepResponse({ ...spec, loadN: 1e9 }, chamber, 0.1)).toMatchObject({ riseTimeS: null, finalSpeedMS: 0 });
  });

  it('an underdamped chamber overshoots the steady speed', () => {
    const response = stepResponse({ ...spec, loadN: 100 }, { bulkModulusPa: 1.5e9, volumeM3: 1e-3, massKg: 400 }, 1);
    expect(response.overshoot).toBeGreaterThan(0);
  });
});

describe('refusals', () => {
  it('names the problem and leaves the document unchanged', () => {
    for (const [params, text] of [
      [{ ...base, rodDiameterMm: 60 }, /rod .* not smaller than the bore/],
      [{ ...base, direction: 'retract' }, /give rodDiameterMm/],
      [{ ...base, bulkModulusPa: 1e9 }, /together/],
      [{ ...base, loadN: -1 }, /invalid params/],
      [{ ...base, dischargeCoefficient: 1.5 }, /invalid params/],
    ] as const) {
      const result = execute(doc, 'size_hydraulic_cylinder', params);
      expect(result.summary).toMatch(text);
      expect(result.affected).toEqual([]);
      expect(result.document).toEqual(doc);
    }
  });
});
