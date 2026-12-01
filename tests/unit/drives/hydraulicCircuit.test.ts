/** The piston-side geometry per circuit (PHY-23 DRV-V1, 13.44): chamber volume, volume rate and the force law, in and out of the stroke. */
import { describe, expect, it } from 'vitest';
import type { HydraulicCylinder } from '@core/model/hydraulics';
import { circuitGeometry, type CircuitShape } from '@dynamics/sim/hydraulic/circuit';

const cylinder = (extra: Partial<HydraulicCylinder>): HydraulicCylinder => ({
  id: 'hc',
  joint: 'j',
  boreMm: 50,
  rodDiameterMm: 22,
  strokeMm: 200,
  initialExtensionMm: 0,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: 1e7,
  orificeAreaMm2: 2,
  dischargeCoefficient: 0.62,
  oilDensityKgM3: 850,
  bulkModulusPa: 1e9,
  deadVolumeCm3: 100,
  valve: { opening: 1 },
  ...extra,
});
const CAP = 2e-3;
const ANNULUS = 1.5e-3;
const shape = (extra: Partial<HydraulicCylinder>): CircuitShape => {
  const retract = extra.direction === 'retract';
  return {
    cylinder: cylinder(extra),
    drivenAreaM2: retract ? ANNULUS : CAP,
    outletAreaM2: retract ? CAP : ANNULUS,
    capAreaM2: CAP,
    strokeM: 0.2,
    deadVolumeM3: 1e-4,
    returnDeadVolumeM3: 5e-5,
  };
};

describe('circuitGeometry', () => {
  it('meter_in extending: the cap volume grows with the travel, F = A_cap p, no direct supply flow', () => {
    const geometry = circuitGeometry(shape({}), 0.05, 0.1, true);
    expect(geometry.volumeM3).toBeCloseTo(1e-4 + CAP * 0.05, 12);
    expect(geometry.volumeRateM3s).toBeCloseTo(CAP * 0.1, 12);
    expect([geometry.chamberSupplyPa, geometry.forceBaseN, geometry.forceGainM2, geometry.directSupplyFlowM3s]).toEqual([1e7, 0, CAP, 0]);
  });

  it('meter_in retracting: the annulus volume shrinks with the extension, F = -A_ann p', () => {
    const geometry = circuitGeometry(shape({ direction: 'retract' }), 0.05, -0.1, true);
    expect(geometry.volumeM3).toBeCloseTo(1e-4 + ANNULUS * 0.15, 12);
    expect(geometry.volumeRateM3s).toBeCloseTo(ANNULUS * 0.1, 12);
    expect(geometry.forceGainM2).toBe(-ANNULUS);
  });

  it('meter_out extending: the stepped chamber is the annulus at tank supply, F = A_cap ps - A_ann p, the supply gives A_cap rate', () => {
    const geometry = circuitGeometry(shape({ circuit: 'meter_out' }), 0.05, 0.1, true);
    expect(geometry.volumeM3).toBeCloseTo(5e-5 + ANNULUS * 0.15, 12);
    expect(geometry.volumeRateM3s).toBeCloseTo(-ANNULUS * 0.1, 12);
    expect(geometry.chamberSupplyPa).toBe(0);
    expect(geometry.forceBaseN).toBeCloseTo(CAP * 1e7, 6);
    expect(geometry.forceGainM2).toBe(-ANNULUS);
    expect(geometry.directSupplyFlowM3s).toBeCloseTo(CAP * 0.1, 12);
  });

  it('meter_out retracting: the stepped chamber is the cap, F = -(A_ann ps - A_cap p)', () => {
    const geometry = circuitGeometry(shape({ circuit: 'meter_out', direction: 'retract' }), 0.05, -0.1, true);
    expect(geometry.volumeM3).toBeCloseTo(5e-5 + CAP * 0.05, 12);
    expect(geometry.volumeRateM3s).toBeCloseTo(-CAP * 0.1, 12);
    expect(geometry.forceBaseN).toBeCloseTo(-ANNULUS * 1e7, 6);
    expect(geometry.forceGainM2).toBe(CAP);
    expect(geometry.directSupplyFlowM3s).toBeCloseTo(ANNULUS * 0.1, 12);
  });

  it('regenerative: one joined volume, dV/dt = A_rod rate, F = A_rod p', () => {
    const geometry = circuitGeometry(shape({ circuit: 'regenerative' }), 0.05, 0.1, true);
    expect(geometry.volumeM3).toBeCloseTo(1e-4 + 5e-5 + CAP * 0.05 + ANNULUS * 0.15, 12);
    expect(geometry.volumeRateM3s).toBeCloseTo((CAP - ANNULUS) * 0.1, 12);
    expect(geometry.forceGainM2).toBeCloseTo(CAP - ANNULUS, 15);
    expect(geometry.chamberSupplyPa).toBe(1e7);
  });

  it('outside the stroke the volume is held: no volume rate and no direct supply flow in any circuit', () => {
    for (const extra of [
      {},
      { direction: 'retract' as const },
      { circuit: 'meter_out' as const },
      { circuit: 'meter_out' as const, direction: 'retract' as const },
      { circuit: 'regenerative' as const },
    ]) {
      const geometry = circuitGeometry(shape(extra), 0.2, 0.3, false);
      expect(geometry.volumeRateM3s).toBe(0);
      expect(geometry.directSupplyFlowM3s).toBe(0);
    }
  });
});
