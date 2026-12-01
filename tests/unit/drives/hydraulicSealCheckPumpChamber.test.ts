/** Piston-seal leakage, supply check valve and pump flow limit of the hydraulic chamber (PHY-23 DRV-V1, 13.51): closed forms and the energy books of every step. */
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

/** Supply = orifice (incl. check, pump relief, cavity) + leakage + relief + seal loss + work + compression, as a fraction of the largest term. */
function closure(step: ChamberStep): number {
  const terms = [step.supplyJ, step.orificeLossJ, step.leakageLossJ, step.reliefLossJ, step.sealLossJ, step.workJ, step.compressionJ];
  const rest = terms[0]! - terms.slice(1, 5).reduce((a, b) => a + b, 0) - step.workJ - step.compressionJ;
  return Math.abs(rest) / Math.max(1e-12, ...terms.map(Math.abs));
}

function sweep(seed: number): (low: number, high: number) => number {
  let state = seed;
  return (low, high) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low * (high / low) ** (state / 4294967296);
  };
}

describe('piston-seal leakage', () => {
  const g = 2e-11;
  it('G = 0 and an absent seal give the same step, bit for bit', () => {
    const plain = stepChamber(base);
    const zero = stepChamber({ ...base, seal: { m3sPerPa: 0, otherPressurePa: 0 } });
    expect(JSON.stringify({ ...zero, sealLossJ: 0, sealFlowM3s: 0 })).toBe(JSON.stringify({ ...plain, sealLossJ: 0, sealFlowM3s: 0 }));
    expect(zero.supplyJ).toBe(plain.supplyJ);
    expect(zero.orificeLossJ).toBe(plain.orificeLossJ);
  });

  it('towards tank (the meter-in other chamber) it is the leakage law: same pressure bits, loss G p² dt', () => {
    const viaSeal = stepChamber({ ...base, seal: { m3sPerPa: g, otherPressurePa: 0 } });
    const viaLeak = stepChamber({ ...base, leakM3sPerPa: g });
    expect(viaSeal.pressurePa).toBe(viaLeak.pressurePa);
    expect(viaSeal.sealLossJ).toBeCloseTo(viaLeak.leakageLossJ, 12);
    expect(viaSeal.sealFlowM3s).toBeCloseTo(-viaLeak.leakFlowM3s, 20);
    expect(closure(viaSeal)).toBeLessThan(1e-9);
  });

  it('a blocked chamber at p with the volume growing at Q = G (pO - p) holds p: the meter-out creep, books closed', () => {
    const pOther = 1e7;
    const pressure = 9.2e6;
    const q = g * (pOther - pressure);
    const step = stepChamber({
      ...base,
      supplyPa: 0,
      flowCoefficient: 0,
      pressurePa: pressure,
      volumeRateM3s: q,
      seal: { m3sPerPa: g, otherPressurePa: pOther },
    });
    expect(Math.abs(step.pressurePa / pressure - 1)).toBeLessThan(1e-9);
    expect(step.sealFlowM3s).toBeCloseTo(q, 20);
    expect(step.sealLossJ).toBeCloseTo(q * (pOther - pressure) * base.dt, 18);
    expect(step.supplyJ).toBeCloseTo(pOther * q * base.dt, 15);
    expect(closure(step)).toBeLessThan(1e-9);
  });
});

describe('supply check valve', () => {
  it('a load pressure above the supply gives no back flow (the free chamber backs oil to the supply)', () => {
    const input = { ...base, pressurePa: 1.3e7 };
    expect(stepChamber(input).flowM3s).toBeLessThan(0);
    const held = stepChamber({ ...input, checkCrackingPa: 0 });
    expect(held.flowM3s).toBe(0);
    expect(held.supplyJ).toBe(0);
    expect(Math.abs(held.pressurePa / 1.3e7 - 1)).toBeLessThan(1e-9);
    expect(closure(held)).toBeLessThan(1e-9);
  });

  it('a check that does not close changes nothing but the cracking drop: forward flow c sqrt(ps - pk - q), the drop is booked as loss', () => {
    const open = stepChamber({ ...base, checkCrackingPa: 0 });
    expect(open.pressurePa).toBe(stepChamber(base).pressurePa);
    const cracked = stepChamber({ ...base, checkCrackingPa: 2e5 });
    expect(cracked.flowM3s).toBeLessThan(open.flowM3s);
    expect(cracked.flowM3s).toBeCloseTo(stepChamber({ ...base, supplyPa: 1e7 - 2e5 }).flowM3s, 20);
    expect(closure(cracked)).toBeLessThan(1e-9);
  });

  it('a cracking pressure above the supply keeps it shut', () => {
    const shut = stepChamber({ ...base, checkCrackingPa: 2e7 });
    expect(shut.flowM3s).toBe(0);
  });
});

describe('pump flow limit', () => {
  const qMax = 2e-5;
  it('the valve demand above Qmax gives exactly Qmax: p1 = p0 + beta dt / V (Qmax - dV/dt), the pump pressure q + (Qmax / c)²', () => {
    const rate = 1e-6;
    const step = stepChamber({ ...base, pumpMaxM3s: qMax, volumeRateM3s: rate });
    const k = (base.bulkModulusPa * base.dt) / base.volumeM3;
    expect(step.flowM3s).toBe(qMax);
    expect(Math.abs(step.pressurePa / (base.pressurePa + k * (qMax - rate)) - 1)).toBeLessThan(1e-12);
    const upstream = step.midPressurePa + (qMax / base.flowCoefficient) ** 2;
    expect(upstream).toBeLessThan(base.supplyPa);
    expect(step.supplyJ).toBeCloseTo(upstream * qMax * base.dt, 12);
    expect(step.pumpReliefLossJ).toBe(0);
    expect(closure(step)).toBeLessThan(1e-9);
  });

  it('a valve that passes less than Qmax is unchanged, the pump runs at ps and the surplus is the relief loss ps (Qmax - Q) dt', () => {
    const big = 1e-3;
    const plain = stepChamber(base);
    const step = stepChamber({ ...base, pumpMaxM3s: big });
    expect(step.pressurePa).toBe(plain.pressurePa);
    expect(step.flowM3s).toBe(plain.flowM3s);
    expect(step.supplyJ).toBeCloseTo(base.supplyPa * big * base.dt, 9);
    expect(step.pumpReliefLossJ).toBeCloseTo(base.supplyPa * (big - plain.flowM3s) * base.dt, 9);
    expect(closure(step)).toBeLessThan(1e-9);
  });

  it('with a check valve the limit and the check agree: forward flow only, in [0, Qmax]', () => {
    for (const pressurePa of [0, 3e6, 9.9e6, 1.5e7]) {
      const step = stepChamber({ ...base, pressurePa, pumpMaxM3s: qMax, checkCrackingPa: 1e5 });
      expect(step.flowM3s).toBeGreaterThanOrEqual(0);
      expect(step.flowM3s).toBeLessThanOrEqual(qMax);
      expect(closure(step)).toBeLessThan(1e-9);
    }
  });
});

describe('the books close on a seeded sweep', () => {
  it('seal + check + pump limit + leakage + relief, both flow directions, onsets and void refills: 1e-9 on 6000 steps', () => {
    const draw = sweep(20260101);
    let worst = 0;
    let cavitated = 0;
    for (let i = 0; i < 6000; i++) {
      const supplyPa = i % 2 === 0 ? draw(1e5, 3e7) : 0;
      const input: ChamberStepInput = {
        pressurePa: i % 7 === 0 ? 0 : draw(1e3, 4e7),
        supplyPa,
        flowCoefficient: i % 11 === 0 ? 0 : draw(1e-9, 1e-6),
        bulkModulusPa: draw(1e8, 2e9),
        volumeM3: draw(1e-5, 1e-3),
        volumeRateM3s: (i % 3 === 0 ? -1 : 1) * draw(1e-8, 1e-3),
        voidM3: i % 5 === 0 ? draw(1e-9, 1e-6) : 0,
        dt: draw(1e-5, 1e-3),
        ...(i % 3 === 0 ? { leakM3sPerPa: draw(1e-13, 1e-10) } : {}),
        ...(i % 4 === 0 ? { relief: { crackingPa: draw(1e6, 3e7), m3sPerPa: draw(1e-12, 1e-9) } } : {}),
        // its own index: odd steps (supply 0) carry the real meter_out chamber, the seal fed from ps
        ...(i % 3 !== 2 ? { seal: { m3sPerPa: draw(1e-13, 1e-10), otherPressurePa: i % 4 < 2 ? 1e7 : 0 } } : {}),
        ...(i % 6 < 3 ? { checkCrackingPa: i % 6 === 0 ? 0 : draw(1e3, 1e6) } : {}),
        ...(i % 5 < 3 ? { pumpMaxM3s: draw(1e-7, 1e-3) } : {}),
      };
      const step = stepChamber(input);
      worst = Math.max(worst, closure(step));
      if (step.cavitated) cavitated++;
      expect(step.pressurePa).toBeGreaterThanOrEqual(0);
      const stiffness = (input.volumeM3 * Math.max(input.pressurePa, step.pressurePa) ** 2) / (2 * input.bulkModulusPa);
      const scale = Math.max(1e-12, Math.abs(step.supplyJ), Math.abs(step.workJ), Math.abs(step.compressionJ), stiffness);
      // V (p1² - p0²) / 2 beta subtracts two stored energies: its rounding is eps p / dp of the work, so on a stiff step the cavity residual can be a few 1e-8 of the stored energy below 0 without a negative loss
      expect(step.orificeLossJ).toBeGreaterThan(-1e-8 * scale);
      if (!step.cavitated) {
        const stored = (input.volumeM3 * (step.pressurePa - input.pressurePa)) / input.bulkModulusPa;
        const fed =
          (step.flowM3s + step.sealFlowM3s - step.leakFlowM3s - step.reliefFlowM3s - input.volumeRateM3s - input.voidM3 / input.dt) *
          input.dt;
        const moved =
          (Math.abs(step.flowM3s) + Math.abs(input.volumeRateM3s) + Math.abs(step.sealFlowM3s) + input.voidM3 / input.dt) * input.dt;
        const rounding = (1e-14 * input.volumeM3 * (step.pressurePa + input.pressurePa)) / input.bulkModulusPa;
        expect(Math.abs(fed - stored)).toBeLessThan(1e-9 * Math.max(moved, Math.abs(stored)) + rounding);
      }
      expect(step.sealLossJ).toBeGreaterThanOrEqual(0);
      expect(step.pumpReliefLossJ).toBeGreaterThanOrEqual(-1e-12);
      if (input.checkCrackingPa !== undefined) expect(step.flowM3s).toBeGreaterThanOrEqual(0);
      if (input.pumpMaxM3s !== undefined) expect(step.flowM3s).toBeLessThanOrEqual(input.pumpMaxM3s * (1 + 1e-12));
    }
    expect(cavitated).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1e-9);
  });
});
