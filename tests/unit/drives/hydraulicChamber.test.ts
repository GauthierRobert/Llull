/** The chamber step in isolation (PHY-23 DRV-V1): compression as a state function, the void refill solved at its own midpoint, mass and energy closure through a cavitation cycle. */
import { describe, expect, it } from 'vitest';
import type { SimulationState } from '@core/dynamics/physicsEngine';
import type { DynamicsModel } from '@core/model/dynamics';
import { buildHydraulics, HYD_AUX } from '@dynamics/sim/hydraulic/block';
import { HYD_CAVITATION_FLOOR, stepChamber, type ChamberStepInput } from '@dynamics/sim/hydraulic/chamber';

const base: ChamberStepInput = {
  pressurePa: 5e6,
  supplyPa: 1e7,
  flowCoefficient: 2e-8,
  bulkModulusPa: 1e9,
  volumeM3: 3e-4,
  volumeRateM3s: 0,
  voidM3: 0,
  dt: 1e-4,
};

describe('stepChamber books', () => {
  it('a plain step: compression = V (p1² - p0²) / (2 beta) and the supply splits exactly into loss + work + compression', () => {
    const step = stepChamber({ ...base, volumeRateM3s: 1e-3 });
    expect(step.cavitated).toBe(false);
    expect(step.compressionJ).toBeCloseTo((base.volumeM3 * (step.pressurePa ** 2 - base.pressurePa ** 2)) / (2 * base.bulkModulusPa), 9);
    expect(step.supplyJ - step.orificeLossJ - step.workJ - step.compressionJ).toBeCloseTo(0, 9);
  });

  it('onset: the pressure falls to tank, the void opens, the the compression is V (p1² - p0²) / 2β and no cavity loss is booked (the energy-consistent mean pressure closes the books)', () => {
    const step = stepChamber({ ...base, volumeRateM3s: 0.05, flowCoefficient: 1e-9 });
    expect(step.cavitated).toBe(true);
    expect(step.pressurePa).toBe(0);
    expect(step.voidM3).toBeGreaterThan(0);
    expect(step.compressionJ).toBeCloseTo((-base.volumeM3 * base.pressurePa ** 2) / (2 * base.bulkModulusPa), 9);
    // supply = loss + piston work + compression, the books close to rounding, with no energy created by the void
    expect(step.supplyJ - step.orificeLossJ - step.workJ - step.compressionJ).toBeCloseTo(0, 9);
    expect(step.orificeLossJ).toBeGreaterThanOrEqual((base.supplyPa - step.midPressurePa) * step.flowM3s * base.dt - 1e-9);
    expect(step.orificeLossJ).toBeGreaterThan(0);
    // the cavity part of the loss is 0 at onset (it was -8.7 J on this step with the midpoint pressure p0 / 2)
    expect(Math.abs(step.orificeLossJ - (base.supplyPa - step.midPressurePa) * step.flowM3s * base.dt)).toBeLessThan(1e-9);
    // mass: Q dt = dV - Δvoid + V (p1 - p0) / beta
    const mass = step.flowM3s * base.dt - (0.05 * base.dt - step.voidM3 + (base.volumeM3 * (0 - base.pressurePa)) / base.bulkModulusPa);
    expect(Math.abs(mass)).toBeLessThan(1e-12);
  });

  it('refill: a void the orifice can fill in one step ends at a positive pressure solved at the midpoint, with the mass conserved', () => {
    const voidM3 = 2e-9;
    const step = stepChamber({ ...base, pressurePa: 0, voidM3, volumeRateM3s: 0 });
    expect(step.voidM3).toBe(0);
    expect(step.pressurePa).toBeGreaterThan(0);
    expect(step.midPressurePa).toBeCloseTo(step.pressurePa / 2, 6);
    const mass = step.flowM3s * base.dt - (-(0 - voidM3) + (base.volumeM3 * step.pressurePa) / base.bulkModulusPa);
    expect(Math.abs(mass)).toBeLessThan(1e-15);
    expect(step.compressionJ).toBeCloseTo((base.volumeM3 * step.pressurePa ** 2) / (2 * base.bulkModulusPa), 9);
    // the cavity part of the loss is the collapse of the void: mid · void0 >= 0
    const cavity = step.orificeLossJ - (base.supplyPa - step.midPressurePa) * step.flowM3s * base.dt;
    expect(cavity).toBeCloseTo(step.midPressurePa * voidM3, 12);
    expect(cavity).toBeGreaterThan(0);
  });

  it('a void larger than one step of orifice flow stays open at tank pressure and shrinks', () => {
    const step = stepChamber({ ...base, pressurePa: 0, voidM3: 1e-3, volumeRateM3s: 0 });
    expect(step.cavitated).toBe(true);
    expect(step.pressurePa).toBe(0);
    expect(step.voidM3).toBeLessThan(1e-3);
    expect(step.voidM3).toBeGreaterThan(0);
  });

  it('the cavitation floor: a void of 1e-12 of the chamber volume is rounding (not counted), one of 1e-8 is counted by the block', () => {
    const dynamics = {
      joints: { j: { id: 'j', kind: 'prismatic' } },
      hydraulicCylinders: {
        hc: {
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
          deadVolumeCm3: 300,
          valve: { opening: 1e-6 },
        },
      },
    } as unknown as DynamicsModel;
    const build = buildHydraulics(dynamics, { timestep: 1e-4, inertiaOf: () => 100, signOf: () => 1, auxOffset: 0 });
    if (build === null || 'code' in build) throw new Error('the cylinder did not build');
    const volume = 300e-6;
    const counted = (voidFraction: number): number => {
      const aux = build.block.aux0.slice();
      aux[HYD_AUX.void] = voidFraction * volume;
      const state = { time: 0, jointPosition: { j: 0 }, jointVelocity: { j: 0 } } as unknown as SimulationState;
      return build.block.advance(state, aux, 1e-4).aux[HYD_AUX.cavitated] ?? Number.NaN;
    };
    expect(counted(1e-12)).toBe(0);
    expect(counted(1e-8)).toBe(1);
    expect(HYD_CAVITATION_FLOOR).toBeLessThan(1e-6);
  });
});
