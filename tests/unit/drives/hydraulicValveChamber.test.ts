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

/** Supply = orifice loss + leakage loss + relief loss + work + compression, J, as a fraction of the largest term. */
function closure(step: ChamberStep): number {
  const terms = [step.supplyJ, step.orificeLossJ, step.leakageLossJ, step.reliefLossJ, step.workJ, step.compressionJ];
  const rest = step.supplyJ - step.orificeLossJ - step.leakageLossJ - step.reliefLossJ - step.workJ - step.compressionJ;
  return Math.abs(rest) / Math.max(1e-12, ...terms.map(Math.abs));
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

describe('relief valve (to tank, Q_r = Kr max(0, p - pc))', () => {
  const relief = { crackingPa: 6e6, m3sPerPa: 2e-12 };

  it('a cracking pressure above every pressure the chamber reaches changes nothing, bit for bit', () => {
    const plain = stepChamber({ ...base, volumeRateM3s: 1e-3 });
    expect(stepChamber({ ...base, volumeRateM3s: 1e-3, relief: { crackingPa: 1e9, m3sPerPa: 1e-9 } })).toEqual(plain);
    expect(plain.reliefFlowM3s).toBe(0);
    expect(plain.reliefLossJ).toBe(0);
  });

  it('the steady pressure above the cracking pressure is the closed form of c sqrt(ps - p) = Kr (p - pc) (+ Cl p): y² + (c² / G) y + c² (H / G - ps) = 0, y = G p - H', () => {
    for (const leak of [0, 1e-13]) {
      const [c, g, h] = [base.flowCoefficient, relief.m3sPerPa + leak, relief.m3sPerPa * relief.crackingPa];
      const disc = (c * c) ** 2 / (g * g) + 4 * c * c * (base.supplyPa - h / g);
      const root = (-(c * c) / g + Math.sqrt(disc)) / 2;
      const expected = (root + h) / g;
      const step = settle({ ...base, leakM3sPerPa: leak, relief });
      expect(expected).toBeGreaterThan(relief.crackingPa);
      expect(Math.abs(step.pressurePa / expected - 1)).toBeLessThan(1e-9);
      expect(Math.abs(step.reliefFlowM3s / (relief.m3sPerPa * (expected - relief.crackingPa)) - 1)).toBeLessThan(1e-8);
      expect(Math.abs(step.flowM3s / (c * Math.sqrt(base.supplyPa - expected)) - 1)).toBeLessThan(1e-9);
      expect(step.reliefLossJ).toBeCloseTo(step.reliefFlowM3s * expected * 1e-2, 6);
    }
  });

  it('a load pushing oil back holds the pressure at pc + (A v - c sqrt(p - ps)) / Kr: the closed form of the overrunning steady state', () => {
    // the piston shrinks the chamber at 0.6 L/s; the supply (1 MPa) is below the pressure, the valve passes oil back to it and the relief valve takes the rest
    const input: ChamberStepInput = { ...base, supplyPa: 1e6, volumeRateM3s: -6e-4, relief };
    const [c, kr] = [input.flowCoefficient, relief.m3sPerPa];
    const demand = 6e-4;
    // Kr s² + c s + Kr (ps - pc) - demand = 0 with s = sqrt(p - ps)
    const s = (-c + Math.sqrt(c * c - 4 * kr * (kr * (input.supplyPa - relief.crackingPa) - demand))) / (2 * kr);
    const expected = input.supplyPa + s * s;
    const step = settle(input);
    expect(expected).toBeGreaterThan(relief.crackingPa);
    expect(Math.abs(step.pressurePa / expected - 1)).toBeLessThan(1e-9);
    expect(step.flowM3s).toBeLessThan(0);
    expect(Math.abs(step.reliefFlowM3s - step.flowM3s - demand) / demand).toBeLessThan(1e-9);
    // without the relief valve the same push drives the chamber far higher
    expect(settle({ ...input, relief: { crackingPa: 1e12, m3sPerPa: 1 } }).pressurePa).toBeGreaterThan(5 * expected);
  });

  it('the relief loss is >= 0 and the books close on a seeded sweep (relief + leakage, flows both ways, onsets, void refills)', () => {
    const log = sweep(4242);
    let relieved = 0;
    let cavitating = 0;
    for (let i = 0; i < 5000; i++) {
      const input: ChamberStepInput = {
        pressurePa: log(1e4, 2e7),
        supplyPa: log(1e4, 3e7),
        flowCoefficient: log(1e-9, 1e-6),
        bulkModulusPa: log(1e8, 2e9),
        volumeM3: log(1e-6, 1e-3),
        volumeRateM3s: log(1e-6, 1e-1) * (i % 3 === 0 ? -1 : 1),
        voidM3: i % 5 === 0 ? log(1e-10, 1e-6) : 0,
        dt: log(1e-5, 1e-3),
        leakM3sPerPa: i % 2 === 0 ? log(1e-13, 1e-9) : 0,
        relief: { crackingPa: log(1e5, 2e7), m3sPerPa: log(1e-12, 1e-8) },
      };
      const step = stepChamber(input);
      expect(step.reliefLossJ).toBeGreaterThanOrEqual(0);
      expect(closure(step)).toBeLessThan(1e-9);
      const opened = input.volumeRateM3s * input.dt + input.voidM3;
      const mass =
        step.flowM3s * input.dt -
        (step.leakFlowM3s + step.reliefFlowM3s) * input.dt -
        (opened - step.voidM3 + (input.volumeM3 * (step.pressurePa - input.pressurePa)) / input.bulkModulusPa);
      expect(Math.abs(mass) / Math.max(Math.abs(step.flowM3s * input.dt), Math.abs(opened), 1e-18)).toBeLessThan(1e-9);
      if (step.reliefFlowM3s > 0) relieved++;
      if (step.cavitated) cavitating++;
    }
    expect(relieved).toBeGreaterThan(500);
    expect(cavitating).toBeGreaterThan(200);
  });
});

describe('the onset residual with the relief valve open at the mean pressure', () => {
  it('|f(mid)| = 0 with p0 / 2 above the cracking pressure: the bisection root of mid (rate - Q + L) = V p0² / (2 beta dt), so a non-monotone loss term would be caught', () => {
    const input: ChamberStepInput = {
      ...base,
      pressurePa: 2e7,
      supplyPa: 3e6,
      flowCoefficient: 1e-9,
      volumeRateM3s: 0.1,
      leakM3sPerPa: 1e-12,
      relief: { crackingPa: 4e6, m3sPerPa: 5e-8 },
    };
    const step = stepChamber(input);
    expect(step.cavitated).toBe(true);
    expect(step.midPressurePa).toBeGreaterThan(input.relief?.crackingPa ?? Number.NaN);
    expect(step.midPressurePa).toBeLessThan(input.pressurePa / 2);
    const mid = step.midPressurePa;
    const flow = input.flowCoefficient * Math.sign(input.supplyPa - mid) * Math.sqrt(Math.abs(input.supplyPa - mid));
    const lost = (input.leakM3sPerPa ?? 0) * mid + 5e-8 * (mid - 4e6);
    const target = (input.volumeM3 * input.pressurePa ** 2) / (2 * input.bulkModulusPa * input.dt);
    const residual = mid * (input.volumeRateM3s - flow + lost) - target;
    expect(Math.abs(residual) / target).toBeLessThan(1e-9);
    expect(step.reliefFlowM3s).toBeCloseTo(5e-8 * (mid - 4e6), 9);
    expect(closure(step)).toBeLessThan(1e-9);
  });
});
