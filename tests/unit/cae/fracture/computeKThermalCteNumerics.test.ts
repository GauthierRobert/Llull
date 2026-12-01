import { describe, expect, it } from 'vitest';
import { interactionIntegral, isIntegralFailure, type PlaneModel } from '@cae/fracture/interactionIntegral';
import { expansionAt, type AlphaSeries, type PlaneThermal } from '@cae/fracture/thermalExpansion';
import { seamedGrid, westergaardDisplacement, type Disp } from './ringFixtures';

const material = { E: 210000, nu: 0.3, state: 'plane_stress' as const };
const REF = 293.15;
const constant = (alpha: number): AlphaSeries => ({ kelvin: [], alpha: [alpha] });
const KI_REF = 50 * Math.sqrt(Math.PI);

/** K_I of ring 2 (mm unit system, E in MPa: K in MPa sqrt(mm)). */
function ringK(model: PlaneModel, thermal: PlaneThermal | undefined, angle = 0): { KI: number; KII: number } {
  const found = interactionIntegral(thermal === undefined ? model : { ...model, thermal }, { tip: [0, 0], angle, material }, 4);
  if (isIntegralFailure(found)) throw new Error(found.message);
  return { KI: found[1]?.KI ?? Number.NaN, KII: found[1]?.KII ?? Number.NaN };
}

/** Temperature per node from a function of the crack-frame position (local x, y) of the node. */
const temperatureOf = (model: PlaneModel, angle: number, at: (x: number, y: number) => number): Map<number, number> =>
  new Map(
    [...model.coords].map(([id, [gx, gy]]) => [
      id,
      at(Math.cos(angle) * gx + Math.sin(angle) * gy, -Math.sin(angle) * gx + Math.cos(angle) * gy),
    ]),
  );

describe('T-dependent secant CTE: manufactured solution', () => {
  // alpha_s(T) = c + d (T - T_ref) gives eps_th = c dT + d dT^2. With dT(x) = (-c + sqrt(c^2 + 4 d F x)) / (2 d) the strain is exactly F x
  // (harmonic: compatible, stress-free), so the free expansion u = F (x^2/2 - y^2/2, x y) has K = 0 and needs the d alpha / dT term.
  const [c, d, F] = [10e-6, 2e-8, 2e-3];
  const series: AlphaSeries = { kelvin: [100, 500], alpha: [c + d * (100 - REF), c + d * (500 - REF)] };
  const residual = (cells: number, axes: readonly [AlphaSeries, AlphaSeries] = [series, series]): { KI: number; KII: number } => {
    const model = seamedGrid({ type: 'CPS8', cells, half: 0.5, displacement: (x, y) => [F * ((x * x) / 2 - (y * y) / 2), F * x * y] });
    const temperature = temperatureOf(model, 0, (x) => REF + (-c + Math.sqrt(c * c + 4 * d * F * x)) / (2 * d));
    return ringK(model, { temperature, referenceK: REF, axisAngle: 0, axes });
  };

  it('a free (compatible) expansion with alpha_s(T) = c + d dT has K = 0, converging with the mesh', () => {
    const [coarse, fine] = [residual(10), residual(20)];
    expect(Math.abs(coarse.KI) / KI_REF).toBeLessThan(5e-4);
    expect(Math.abs(coarse.KII) / KI_REF).toBeLessThan(5e-4);
    expect(Math.abs(fine.KI)).toBeLessThan(0.5 * Math.abs(coarse.KI));
  });

  it('the constant secant c alone (no alpha(T)) is wrong for the same field: the d alpha / dT physics is what makes K = 0', () => {
    const wrong = residual(10, [constant(c), constant(c)]);
    expect(Math.abs(wrong.KI)).toBeGreaterThan(30 * Math.abs(residual(10).KI));
  });

  it('the derivative of the thermal strain is alpha_s + (T - T_ref) d alpha_s / dT per axis, rotated into the crack frame', () => {
    const slope = (series.alpha[1] ?? 0) - (series.alpha[0] ?? 0);
    const thermal: PlaneThermal = {
      temperature: new Map(),
      referenceK: REF,
      axisAngle: 0.9,
      axes: [series, { kelvin: [200, 400], alpha: [9e-6, 15e-6] }],
    };
    const T = 330;
    const h = 1e-4;
    const [low, high, mid] = [expansionAt(thermal, T - h, 0.4), expansionAt(thermal, T + h, 0.4), expansionAt(thermal, T, 0.4)];
    mid.rate.forEach((value, i) => expect(Math.abs(value - ((high.strain[i] ?? 0) - (low.strain[i] ?? 0)) / (2 * h))).toBeLessThan(1e-12));
    expect(slope / (500 - 100)).toBeCloseTo(d, 18);
    const isotropic = expansionAt({ ...thermal, axes: [series, series] }, T, 0.4);
    expect(isotropic.strain[2]).toBeCloseTo(0, 18);
    expect(isotropic.rate[0]).toBeCloseTo(c + d * (T - REF) + (T - REF) * d, 15);
  });

  it('outside the table the CTE is the end value with no slope', () => {
    const thermal: PlaneThermal = { temperature: new Map(), referenceK: REF, axisAngle: 0, axes: [series, series] };
    const below = expansionAt(thermal, 50, 0);
    expect(below.strain[0]).toBeCloseTo((series.alpha[0] ?? 0) * (50 - REF), 15);
    expect(below.rate[0]).toBeCloseTo(series.alpha[0] ?? 0, 15);
    expect(expansionAt(thermal, 600, 0).rate[0]).toBeCloseTo(series.alpha[1] ?? 0, 15);
  });
});

describe('thermal term linearity and equal-CTE identities', () => {
  const model = seamedGrid({ type: 'CPS8', cells: 10, half: 0.5, displacement: westergaardDisplacement(50, 1, material) });
  const temperature = temperatureOf(model, 0, (x) => REF + 100 * x);
  const base = { temperature, referenceK: REF, axisAngle: 0 };
  const [c, d] = [10e-6, 3e-8];
  const thermalOf = (alpha: AlphaSeries): PlaneThermal => ({ ...base, axes: [alpha, alpha] });

  it('K(alpha_s = c + d dT) - K(none) = [K(alpha_s = c) - K(none)] + [K(alpha_s = d dT) - K(none)] (the integral is linear in the eigenstrain)', () => {
    const none = ringK(model, undefined).KI;
    const [both, onlyC, onlyD] = [
      ringK(model, thermalOf({ kelvin: [100, 500], alpha: [c + d * (100 - REF), c + d * (500 - REF)] })).KI,
      ringK(model, thermalOf(constant(c))).KI,
      ringK(model, thermalOf({ kelvin: [100, 500], alpha: [d * (100 - REF), d * (500 - REF)] })).KI,
    ];
    expect(Math.abs(onlyD - none)).toBeGreaterThan(1e-3 * Math.abs(onlyC - none));
    expect(Math.abs(both - none - (onlyC - none) - (onlyD - none))).toBeLessThan(1e-9 * Math.abs(onlyC - none));
  });

  it('a table of equal rows gives the same K as the constant CTE, and an isotropic pair of axes the same as any rotation of them', () => {
    const constantK = ringK(model, thermalOf(constant(c))).KI;
    expect(ringK(model, thermalOf({ kelvin: [100, 500], alpha: [c, c] })).KI).toBeCloseTo(constantK, 9);
    const rotated: PlaneThermal = { ...thermalOf(constant(c)), axisAngle: 1.1 };
    expect(ringK(model, rotated).KI).toBeCloseTo(constantK, 9);
  });

  it('the thermal strain term is linear in alpha: K(2 alpha) - K(0) = 2 (K(alpha) - K(0))', () => {
    const none = ringK(model, undefined).KI;
    const [one, two] = [ringK(model, thermalOf(constant(c))).KI, ringK(model, thermalOf(constant(2 * c))).KI];
    expect(two - none).toBeCloseTo(2 * (one - none), 6);
  });
});

describe('orthotropic in-plane CTE with an isotropic stiffness (crack frame rotated against the material axes)', () => {
  const [a1, a2, G] = [8e-6, 16e-6, 100];
  const cases: readonly { name: string; crack: number; axis: number }[] = [
    { name: 'axes on the crack frame', crack: 0, axis: 0 },
    { name: 'material axes at 30 degrees', crack: 0, axis: Math.PI / 6 },
    { name: 'crack frame at 40 degrees, material axes at 70 degrees', crack: 0.7, axis: 1.2 },
  ];
  it.each(cases)('uniform dT and linear gradient: free expansion has K = 0 ($name)', ({ crack, axis }) => {
    const psi = axis - crack;
    const [c2, s2, cs] = [Math.cos(psi) ** 2, Math.sin(psi) ** 2, Math.sin(psi) * Math.cos(psi)];
    const [A11, A22, A12] = [a1 * c2 + a2 * s2, a1 * s2 + a2 * c2, (a1 - a2) * cs];
    const axes: readonly [AlphaSeries, AlphaSeries] = [constant(a1), constant(a2)];
    const [uniform, gradient]: [Disp, Disp] = [
      (x, y) => [G * (A11 * x + A12 * y), G * (A12 * x + A22 * y)],
      (x, y) => [G * ((A11 * x * x) / 2 - (A22 * y * y) / 2), G * (A22 * x * y + A12 * x * x)],
    ];
    const [flat, ramp] = [
      seamedGrid({ type: 'CPS8', cells: 10, half: 0.5, angle: crack, displacement: uniform }),
      seamedGrid({ type: 'CPS8', cells: 10, half: 0.5, angle: crack, displacement: gradient }),
    ];
    const heated = ringK(flat, { temperature: temperatureOf(flat, crack, () => REF + G), referenceK: REF, axisAngle: axis, axes }, crack);
    expect(Math.abs(heated.KI) / KI_REF).toBeLessThan(1e-6);
    expect(Math.abs(heated.KII) / KI_REF).toBeLessThan(1e-6);
    const thermal = { temperature: temperatureOf(ramp, crack, (x) => REF + G * x), referenceK: REF, axisAngle: axis, axes };
    const graded = ringK(ramp, thermal, crack);
    expect(Math.abs(graded.KI) / KI_REF).toBeLessThan(2e-3);
    expect(Math.abs(graded.KII) / KI_REF).toBeLessThan(2e-3);
    if (axis !== crack) {
      // the term matters and the axes matter: the same field with the axes ignored (rotated 90 degrees) is not stress-free
      const wrong = ringK(ramp, { ...thermal, axisAngle: axis + Math.PI / 2 }, crack);
      expect(Math.abs(wrong.KI) + Math.abs(wrong.KII)).toBeGreaterThan(20 * (Math.abs(graded.KI) + Math.abs(graded.KII)));
    }
  });
});
