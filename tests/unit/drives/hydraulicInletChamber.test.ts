/** Two-chamber step of a meter_out cylinder with inlet compressibility (PHY-23 DRV-V1, 13.53): decoupling, the coupled fixed point, mass and the energy books of the pair. */
import { describe, expect, it } from 'vitest';
import { stepChamber, type ChamberStepInput } from '@dynamics/sim/hydraulic/chamber';
import { pairBooks, stepTwoChambers, type TwoChamberInput } from '@dynamics/sim/hydraulic/twoChamber';

const inlet: ChamberStepInput = {
  pressurePa: 1e7,
  supplyPa: 1e7,
  flowCoefficient: 1e-7,
  bulkModulusPa: 1e9,
  volumeM3: 5e-4,
  volumeRateM3s: 1e-4,
  voidM3: 0,
  dt: 1e-4,
};
const outlet: ChamberStepInput = { ...inlet, pressurePa: 6e6, supplyPa: 0, flowCoefficient: 2e-7, volumeM3: 6e-4, volumeRateM3s: -8e-5 };
const pair = (sealM3sPerPa: number): TwoChamberInput => ({ inlet, outlet, sealM3sPerPa });

function sweep(seed: number): (low: number, high: number) => number {
  let state = seed;
  return (low, high) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low * (high / low) ** (state / 4294967296);
  };
}

describe('stepTwoChambers', () => {
  it('without a seal the chambers are independent: each is the single-chamber step, bit for bit', () => {
    const step = stepTwoChambers(pair(0));
    expect(JSON.stringify(step.inlet)).toBe(JSON.stringify(stepChamber(inlet)));
    expect(JSON.stringify(step.outlet)).toBe(JSON.stringify(stepChamber(outlet)));
  });

  it('with a seal it is the fixed point of the two single-chamber steps: each chamber sees the other one`s midpoint pressure', () => {
    const g = 5e-11;
    const step = stepTwoChambers(pair(g));
    const inletAgain = stepChamber({ ...inlet, seal: { m3sPerPa: g, otherPressurePa: step.outlet.midPressurePa } });
    const outletAgain = stepChamber({ ...outlet, seal: { m3sPerPa: g, otherPressurePa: step.inlet.midPressurePa } });
    expect(Math.abs(inletAgain.midPressurePa / step.inlet.midPressurePa - 1)).toBeLessThan(1e-12);
    expect(Math.abs(outletAgain.midPressurePa / step.outlet.midPressurePa - 1)).toBeLessThan(1e-12);
    expect(step.inlet.sealFlowM3s + step.outlet.sealFlowM3s).toBeCloseTo(0, 18);
    const loose = stepTwoChambers(pair(0));
    expect(step.outlet.midPressurePa).toBeGreaterThan(loose.outlet.midPressurePa);
    expect(step.inlet.midPressurePa).toBeLessThan(loose.inlet.midPressurePa);
  });

  it('a stiffer bulk modulus puts the inlet at the supply minus the orifice drop (the one-chamber meter_out feeding pressure)', () => {
    const stiff = { ...inlet, bulkModulusPa: 1e13, pressurePa: 1e7 - (1e-4 / 1e-7) ** 2 };
    const step = stepTwoChambers({ inlet: stiff, outlet: { ...outlet, bulkModulusPa: 1e13 }, sealM3sPerPa: 0 });
    expect(Math.abs(step.inlet.midPressurePa - (1e7 - (stiff.volumeRateM3s / stiff.flowCoefficient) ** 2))).toBeLessThan(1e-4 * 1e7);
  });

  it('a check valve and a pump limit act on the inlet: no back flow, flow at most Qmax, the inlet pressure falls', () => {
    const pulled = { ...inlet, volumeRateM3s: 4e-4, flowCoefficient: 1e-6 };
    const free = stepTwoChambers({ inlet: pulled, outlet, sealM3sPerPa: 0 });
    const limited = stepTwoChambers({ inlet: { ...pulled, pumpMaxM3s: 1e-4 }, outlet, sealM3sPerPa: 0 });
    expect(limited.inlet.flowM3s).toBeLessThanOrEqual(1e-4 * (1 + 1e-12));
    expect(limited.inlet.flowM3s).toBeLessThan(free.inlet.flowM3s);
    expect(limited.inlet.midPressurePa).toBeLessThan(free.inlet.midPressurePa);
    const overrun = stepTwoChambers({
      inlet: { ...inlet, pressurePa: 1.2e7, volumeRateM3s: -1e-4, checkCrackingPa: 0 },
      outlet,
      sealM3sPerPa: 0,
    });
    expect(overrun.inlet.flowM3s).toBe(0);
    expect(stepChamber({ ...inlet, pressurePa: 1.2e7, volumeRateM3s: -1e-4 }).flowM3s).toBeLessThan(0);
  });

  it('both chambers cavitate on their own: a fast pull with a tiny orifice opens a void at tank pressure in each', () => {
    const step = stepTwoChambers({
      inlet: { ...inlet, volumeRateM3s: 5e-2, flowCoefficient: 1e-9, dt: 1e-3 },
      outlet: { ...outlet, volumeRateM3s: 5e-2, flowCoefficient: 1e-9, dt: 1e-3 },
      sealM3sPerPa: 1e-11,
    });
    for (const chamber of [step.inlet, step.outlet]) {
      expect(chamber.cavitated).toBe(true);
      expect(chamber.pressurePa).toBe(0);
      expect(chamber.voidM3).toBeGreaterThan(0);
    }
  });
});

describe('the energy books of the pair close on a seeded sweep', () => {
  it('seal + check + pump limit + leakage + relief, onsets and refills: supply = losses + work (q1 dV1 + q2 dV2) + compression to 1e-9, on 3000 pairs', () => {
    const draw = sweep(20261201);
    let worst = 0;
    let cavitated = 0;
    let sealed = 0;
    for (let i = 0; i < 3000; i++) {
      const dt = draw(1e-5, 1e-3);
      const bulkModulusPa = draw(1e8, 2e9);
      const feed: ChamberStepInput = {
        pressurePa: i % 7 === 0 ? 0 : draw(1e3, 3e7),
        supplyPa: draw(1e6, 3e7),
        flowCoefficient: draw(1e-9, 1e-6),
        bulkModulusPa,
        volumeM3: draw(1e-5, 1e-3),
        volumeRateM3s: (i % 3 === 0 ? -1 : 1) * draw(1e-8, 1e-3),
        voidM3: i % 5 === 0 ? draw(1e-9, 1e-6) : 0,
        dt,
        ...(i % 6 < 3 ? { checkCrackingPa: i % 6 === 0 ? 0 : draw(1e3, 1e6) } : {}),
        ...(i % 5 < 3 ? { pumpMaxM3s: draw(1e-7, 1e-3) } : {}),
      };
      const drain: ChamberStepInput = {
        pressurePa: i % 9 === 0 ? 0 : draw(1e3, 4e7),
        supplyPa: 0,
        flowCoefficient: i % 11 === 0 ? 0 : draw(1e-9, 1e-6),
        bulkModulusPa,
        volumeM3: draw(1e-5, 1e-3),
        volumeRateM3s: (i % 2 === 0 ? -1 : 1) * draw(1e-8, 1e-3),
        voidM3: i % 8 === 0 ? draw(1e-9, 1e-6) : 0,
        dt,
        ...(i % 3 === 0 ? { leakM3sPerPa: draw(1e-13, 1e-10) } : {}),
        ...(i % 4 === 0 ? { relief: { crackingPa: draw(1e6, 3e7), m3sPerPa: draw(1e-12, 1e-9) } } : {}),
      };
      const sealM3sPerPa = i % 3 === 2 ? 0 : draw(1e-13, 1e-10);
      const step = stepTwoChambers({ inlet: feed, outlet: drain, sealM3sPerPa });
      const books = pairBooks(step, dt, sealM3sPerPa > 0);
      const work = step.inlet.midPressurePa * feed.volumeRateM3s * dt + step.outlet.midPressurePa * drain.volumeRateM3s * dt;
      const scale = Math.max(1e-12, Math.abs(books.supplyJ), Math.abs(work), Math.abs(books.compressionJ), Math.abs(books.lossJ));
      worst = Math.max(worst, Math.abs(books.supplyJ - books.lossJ - books.workJ - books.compressionJ) / scale);
      expect(Math.abs(books.workJ - work)).toBeLessThan(1e-12 * scale);
      expect(books.sealLossJ).toBeGreaterThanOrEqual(0);
      expect(step.inlet.pressurePa).toBeGreaterThanOrEqual(0);
      expect(step.outlet.pressurePa).toBeGreaterThanOrEqual(0);
      if (sealM3sPerPa > 0) {
        sealed++;
        expect(Math.abs(step.inlet.sealFlowM3s + step.outlet.sealFlowM3s)).toBeLessThan(1e-9 * (Math.abs(step.inlet.sealFlowM3s) + 1e-12));
      }
      if (step.inlet.cavitated || step.outlet.cavitated) cavitated++;
    }
    expect(cavitated).toBeGreaterThan(50);
    expect(sealed).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(1e-9);
  });
});
