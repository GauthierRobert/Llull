/** The chamber step in isolation (PHY-23 DRV-V1): compression as a state function, the void refill solved at its own midpoint, mass and energy closure through a cavitation cycle. */
import { describe, expect, it } from 'vitest';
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

  it('onset: the pressure falls to tank, the void opens, the compression is still the state function and the cavity loss is booked with the orifice loss', () => {
    const step = stepChamber({ ...base, volumeRateM3s: 0.05, flowCoefficient: 1e-9 });
    expect(step.cavitated).toBe(true);
    expect(step.pressurePa).toBe(0);
    expect(step.voidM3).toBeGreaterThan(0);
    expect(step.compressionJ).toBeCloseTo((-base.volumeM3 * base.pressurePa ** 2) / (2 * base.bulkModulusPa), 9);
    // supply = (orifice + cavity) loss + piston work + compression, the books close to rounding
    expect(step.supplyJ - step.orificeLossJ - step.workJ - step.compressionJ).toBeCloseTo(0, 9);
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
  });

  it('a void larger than one step of orifice flow stays open at tank pressure and shrinks', () => {
    const step = stepChamber({ ...base, pressurePa: 0, voidM3: 1e-3, volumeRateM3s: 0 });
    expect(step.cavitated).toBe(true);
    expect(step.pressurePa).toBe(0);
    expect(step.voidM3).toBeLessThan(1e-3);
    expect(step.voidM3).toBeGreaterThan(0);
  });

  it('the cavitation floor is a tiny fraction of the chamber volume', () => {
    expect(HYD_CAVITATION_FLOOR).toBeGreaterThan(0);
    expect(HYD_CAVITATION_FLOOR).toBeLessThan(1e-6);
  });
});
