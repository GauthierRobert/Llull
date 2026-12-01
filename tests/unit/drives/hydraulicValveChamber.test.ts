/** Valve modes of the hydraulic chamber (PHY-23 DRV-V1, 13.44): leakage, relief valve, meter-out and regenerative circuits against their closed forms, and the energy books of every step. */
import { describe, expect, it } from 'vitest';
import { stepChamber, type ChamberStep, type ChamberStepInput } from '@dynamics/sim/hydraulic/chamber';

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

/** Supply = orifice loss + leakage loss + work + compression, J, as a fraction of the largest term. */
function closure(step: ChamberStep): number {
  const terms = [step.supplyJ, step.orificeLossJ, step.leakageLossJ, step.workJ, step.compressionJ];
  return (
    Math.abs(step.supplyJ - step.orificeLossJ - step.leakageLossJ - step.workJ - step.compressionJ) /
    Math.max(1e-12, ...terms.map(Math.abs))
  );
}

/** Seeded generator of the sweeps (a 32-bit LCG): deterministic. */
function sweep(seed: number): (low: number, high: number) => number {
  let state = seed;
  return (low, high) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low * (high / low) ** (state / 4294967296);
  };
}

/** Steps a fixed-volume chamber to its steady pressure. */
function settle(input: ChamberStepInput, steps = 400): ChamberStep {
  let step = stepChamber({ ...input, dt: 1e-2 });
  for (let i = 1; i < steps; i++) step = stepChamber({ ...input, dt: 1e-2, pressurePa: step.pressurePa });
  return step;
}

describe('leakage (laminar, chamber to tank)', () => {
  const leak = 1.5e-11;

  it('Cl = 0 and an absent coefficient give the same step bit for bit, with no leakage energy', () => {
    const plain = stepChamber({ ...base, volumeRateM3s: 1e-3 });
    const zero = stepChamber({ ...base, volumeRateM3s: 1e-3, leakM3sPerPa: 0 });
    expect(zero).toEqual(plain);
    expect(plain.leakageLossJ).toBe(0);
    expect(plain.leakFlowM3s).toBe(0);
  });

  it('the steady pressure is the closed form of c sqrt(ps - p) = Cl p: p = (-c² + sqrt(c⁴ + 4 Cl² c² ps)) / (2 Cl²)', () => {
    const c = base.flowCoefficient;
    const expected = (-c * c + Math.sqrt(c ** 4 + 4 * leak * leak * c * c * base.supplyPa)) / (2 * leak * leak);
    const step = settle({ ...base, leakM3sPerPa: leak });
    expect(Math.abs(step.pressurePa / expected - 1)).toBeLessThan(1e-9);
    expect(Math.abs(step.flowM3s / (c * Math.sqrt(base.supplyPa - expected)) - 1)).toBeLessThan(1e-9);
    expect(Math.abs(step.leakFlowM3s / (leak * expected) - 1)).toBeLessThan(1e-9);
    expect(step.leakFlowM3s).toBeCloseTo(step.flowM3s, 12);
    expect(step.leakageLossJ).toBeCloseTo(leak * expected * expected * 1e-2, 6);
  });

  it('the steady pressure is lower than without leakage and the loss is positive', () => {
    const tight = settle({ ...base, leakM3sPerPa: 0 });
    const leaky = settle({ ...base, leakM3sPerPa: leak });
    expect(tight.pressurePa).toBeGreaterThan(0.9999 * base.supplyPa);
    expect(leaky.pressurePa).toBeLessThan(tight.pressurePa);
    expect(leaky.leakageLossJ).toBeGreaterThan(0);
  });

  it('a seeded sweep (any flow direction, cavitating onsets, void refills) closes the books and the mass', () => {
    const log = sweep(777);
    let cavitating = 0;
    for (let i = 0; i < 4000; i++) {
      const input: ChamberStepInput = {
        pressurePa: log(1e4, 1e7),
        supplyPa: log(1e4, 3e7),
        flowCoefficient: log(1e-9, 1e-6),
        bulkModulusPa: log(1e8, 2e9),
        volumeM3: log(1e-6, 1e-3),
        volumeRateM3s: log(1e-6, 1e-1) * (i % 3 === 0 ? -1 : 1),
        voidM3: i % 5 === 0 ? log(1e-10, 1e-6) : 0,
        dt: log(1e-5, 1e-3),
        leakM3sPerPa: log(1e-13, 1e-9),
      };
      const step = stepChamber(input);
      expect(step.leakageLossJ).toBeGreaterThanOrEqual(0);
      expect(closure(step)).toBeLessThan(1e-9);
      const opened = input.volumeRateM3s * input.dt + input.voidM3;
      const mass =
        step.flowM3s * input.dt -
        step.leakFlowM3s * input.dt -
        (opened - step.voidM3 + (input.volumeM3 * (step.pressurePa - input.pressurePa)) / input.bulkModulusPa);
      expect(Math.abs(mass) / Math.max(Math.abs(step.flowM3s * input.dt), Math.abs(opened), 1e-18)).toBeLessThan(1e-9);
      if (step.cavitated) cavitating++;
    }
    expect(cavitating).toBeGreaterThan(300);
  });
});
