/** Anisotropic (Sih-Paris-Irwin) auxiliary fields: exact-field identities, the isotropic limit and the M - K relation, no mesh needed. */

import { describe, expect, it } from 'vitest';
import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { orthotropicReport } from '@core/model/materialLaws/elastic';
import { cadd, cdiv, cmul, cscale, csqrt, csub, polynomialRoots, type Complex } from '@cae/fracture/complex';
import {
  orthotropicAux,
  orthotropicHooke,
  orthotropicK,
  orthotropicPlane,
  orthotropicRelease,
  outOfPlaneCoupling,
  reducedCompliance,
  type OrthotropicPlane,
} from '@cae/fracture/orthotropicPlane';
import { auxField, effectiveModulus, type Material2D } from '@cae/fracture/williams';

/** Unidirectional carbon / epoxy ply (MPa): a strongly anisotropic, positive definite test material. */
const PLY: OrthotropicConstants = { E1: 140000, E2: 10000, E3: 10000, nu12: 0.3, nu13: 0.3, nu23: 0.4, G12: 5000, G13: 5000, G23: 3600 };

const planeOf = (constants: OrthotropicConstants, state: 'plane_stress' | 'plane_strain', psi: number): OrthotropicPlane => {
  const plane = orthotropicPlane(constants, state, psi);
  if (typeof plane === 'string') throw new Error(plane);
  return plane;
};

/** Displacement of the unit mode (Sih-Paris-Irwin 1965 / Lekhnitskii): written independently of `orthotropicAux`, from the same p_k, q_k. */
function displacement(plane: OrthotropicPlane, mode: 'I' | 'II', x: number, y: number): readonly [number, number] {
  const [mu1, mu2] = plane.roots;
  const [a11, a22, a12, a16, a26] = [
    plane.compliance[0][0],
    plane.compliance[1][1],
    plane.compliance[0][1],
    plane.compliance[0][2],
    plane.compliance[1][2],
  ];
  const p = (mu: Complex): Complex => csub(cadd(cscale(cmul(mu, mu), a11), [a12, 0]), cscale(mu, a16));
  const q = (mu: Complex): Complex => csub(cadd(cscale(mu, a12), cdiv([a22, 0], mu)), [a26, 0]);
  const [s1, s2] = [csqrt(cadd([x, 0], cscale(mu1, y))), csqrt(cadd([x, 0], cscale(mu2, y)))];
  const gap = csub(mu1, mu2);
  const scale = Math.sqrt(2 / Math.PI);
  const pick = (first: Complex, second: Complex): number => cdiv(csub(cmul(first, s2), cmul(second, s1)), gap)[0] * scale;
  if (mode === 'I') return [pick(cmul(mu1, p(mu2)), cmul(mu2, p(mu1))), pick(cmul(mu1, q(mu2)), cmul(mu2, q(mu1)))];
  return [pick(p(mu2), p(mu1)), pick(q(mu2), q(mu1))];
}

const POINTS: readonly (readonly [number, number])[] = [
  [0.3, 0.2],
  [-0.4, 0.5],
  [-0.2, -0.3],
  [0.5, -0.1],
  [0.05, 0.02],
];

describe('reduced compliance', () => {
  it('reproduces the isotropic plane-stress and plane-strain compliance for any rotation', () => {
    const E = 210000;
    const nu = 0.3;
    const iso: OrthotropicConstants = {
      E1: E,
      E2: E,
      E3: E,
      nu12: nu,
      nu13: nu,
      nu23: nu,
      G12: E / (2 * (1 + nu)),
      G13: E / (2 * (1 + nu)),
      G23: E / (2 * (1 + nu)),
    };
    for (const psi of [0, 0.7, 2]) {
      const stress = reducedCompliance(iso, 'plane_stress', psi);
      const strain = reducedCompliance(iso, 'plane_strain', psi);
      const expectStress = [
        [1 / E, -nu / E, 0],
        [-nu / E, 1 / E, 0],
        [0, 0, (2 * (1 + nu)) / E],
      ];
      const k = (1 + nu) / E;
      const expectStrain = [
        [k * (1 - nu), -k * nu, 0],
        [-k * nu, k * (1 - nu), 0],
        [0, 0, 2 * k],
      ];
      stress.forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(expectStress[i]?.[j] ?? 0, 14)));
      strain.forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(expectStrain[i]?.[j] ?? 0, 14)));
    }
  });

  it('is symmetric and positive definite for the ply at any angle, and plane strain is stiffer than plane stress', () => {
    expect(orthotropicReport(PLY).positiveDefinite).toBe(true);
    for (const psi of [0, 0.3, 1.1, 2.5]) {
      const a = reducedCompliance(PLY, 'plane_stress', psi);
      const b = reducedCompliance(PLY, 'plane_strain', psi);
      for (const m of [a, b]) {
        expect(m[0][1]).toBeCloseTo(m[1][0], 18);
        expect(m[0][2]).toBeCloseTo(m[2][0], 18);
        expect(m[1][2]).toBeCloseTo(m[2][1], 18);
      }
      expect(b[0][0]).toBeLessThan(a[0][0]);
      expect(b[1][1]).toBeLessThan(a[1][1]);
    }
  });

  it('couples the out-of-plane strain through k_i = -a_i3 / a33 (isotropic: nu)', () => {
    expect(outOfPlaneCoupling({ ...PLY, E1: 100, E3: 50, nu13: 0.2, nu23: 0.1, E2: 25 })).toEqual([0.2 * 0.5, 0.1 * 2]);
  });
});

describe('polynomial roots', () => {
  it('finds the roots of (z^2 - 2z + 5)(z^2 + 6z + 9.25) and of a near-double pair', () => {
    const roots = polynomialRoots([46.25, 11.5, 2.25, 4, 1]);
    for (const [re, im] of [
      [1, 2],
      [1, -2],
      [-3, 0.5],
      [-3, -0.5],
    ] as const)
      expect(Math.min(...roots.map((root) => Math.hypot(root[0] - re, root[1] - im)))).toBeLessThan(1e-12);
    for (const root of polynomialRoots([1, 0, 2, 0, 1])) expect(Math.hypot(root[0], root[1] - Math.sign(root[1]))).toBeLessThan(1e-7);
  });
});

describe.each([
  ['plane stress, axes along the crack', 'plane_stress', 0],
  ['plane stress, axes at 35 degrees', 'plane_stress', (35 * Math.PI) / 180],
  ['plane strain, axes at -70 degrees', 'plane_strain', (-70 * Math.PI) / 180],
] as const)('Sih-Paris-Irwin fields, %s', (_name, state, psi) => {
  const plane = planeOf(PLY, state, psi);

  it.each(['I', 'II'] as const)(
    'mode %s: the strain of the stress is the symmetric gradient of the displacement, du/dx1 is its x1 derivative',
    (mode) => {
      for (const [x, y] of POINTS) {
        const h = 1e-6;
        const fx = displacement(plane, mode, x + h, y);
        const bx = displacement(plane, mode, x - h, y);
        const fy = displacement(plane, mode, x, y + h);
        const by = displacement(plane, mode, x, y - h);
        const grad = [(fx[0] - bx[0]) / (2 * h), (fy[1] - by[1]) / (2 * h), 0.5 * ((fy[0] - by[0]) / (2 * h) + (fx[1] - bx[1]) / (2 * h))];
        const aux = orthotropicAux(plane, mode, x, y);
        const scale = Math.hypot(...aux.strain);
        aux.strain.forEach((value, i) => expect(Math.abs(value - (grad[i] ?? 0)) / scale).toBeLessThan(2e-6));
        expect(Math.abs(aux.du1 - (fx[0] - bx[0]) / (2 * h)) / scale).toBeLessThan(2e-6);
        expect(Math.abs(aux.du2 - (fx[1] - bx[1]) / (2 * h)) / scale).toBeLessThan(2e-6);
      }
    },
  );

  it.each(['I', 'II'] as const)('mode %s: equilibrium and traction-free crack faces', (mode) => {
    for (const [x, y] of POINTS) {
      const h = 1e-6;
      const at = (dx: number, dy: number): readonly [number, number, number] => orthotropicAux(plane, mode, x + dx, y + dy).stress;
      const [xf, xb, yf, yb] = [at(h, 0), at(-h, 0), at(0, h), at(0, -h)];
      const scale = Math.hypot(...at(0, 0));
      expect(Math.abs((xf[0] - xb[0] + 0) / (2 * h) + (yf[2] - yb[2]) / (2 * h)) / scale).toBeLessThan(5e-6);
      expect(Math.abs((xf[2] - xb[2]) / (2 * h) + (yf[1] - yb[1]) / (2 * h)) / scale).toBeLessThan(5e-6);
    }
    for (const side of [1e-9, -1e-9]) {
      const { stress } = orthotropicAux(plane, mode, -0.7, side);
      expect(Math.abs(stress[1]) * Math.sqrt(0.7)).toBeLessThan(1e-7);
      expect(Math.abs(stress[2]) * Math.sqrt(0.7)).toBeLessThan(1e-7);
    }
  });

  it('is normalised to unit stress intensity: s22 = 1 / sqrt(2 pi x) (mode I), s12 = 1 / sqrt(2 pi x) (mode II) ahead of the tip', () => {
    expect(orthotropicAux(plane, 'I', 0.37, 0).stress[1] * Math.sqrt(2 * Math.PI * 0.37)).toBeCloseTo(1, 12);
    expect(orthotropicAux(plane, 'II', 0.37, 0).stress[2] * Math.sqrt(2 * Math.PI * 0.37)).toBeCloseTo(1, 12);
  });

  it('the energy release rate J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2 equals the contour J-integral of the fields', () => {
    for (const [KI, KII] of [
      [1, 0],
      [0, 1],
      [0.8, -0.5],
    ] as const) {
      const radius = 0.6;
      const count = 4000;
      let total = 0;
      for (let k = 0; k < count; k += 1) {
        const theta = -Math.PI + ((k + 0.5) * 2 * Math.PI) / count;
        const [x, y] = [radius * Math.cos(theta), radius * Math.sin(theta)];
        const [one, two] = [orthotropicAux(plane, 'I', x, y), orthotropicAux(plane, 'II', x, y)];
        const stress = [0, 1, 2].map((i) => KI * (one.stress[i] ?? 0) + KII * (two.stress[i] ?? 0));
        const strain = [0, 1, 2].map((i) => KI * (one.strain[i] ?? 0) + KII * (two.strain[i] ?? 0));
        const [du1, du2] = [KI * one.du1 + KII * two.du1, KI * one.du2 + KII * two.du2];
        const [n1, n2] = [Math.cos(theta), Math.sin(theta)];
        const W =
          0.5 * ((stress[0] ?? 0) * (strain[0] ?? 0) + (stress[1] ?? 0) * (strain[1] ?? 0) + 2 * (stress[2] ?? 0) * (strain[2] ?? 0));
        const t1 = (stress[0] ?? 0) * n1 + (stress[2] ?? 0) * n2;
        const t2 = (stress[2] ?? 0) * n1 + (stress[1] ?? 0) * n2;
        total += (W * n1 - t1 * du1 - t2 * du2) * ((radius * 2 * Math.PI) / count);
      }
      expect(total / orthotropicRelease(plane, KI, KII) - 1).toBeCloseTo(0, 6);
    }
  });

  it('M of a pure auxiliary field gives back its K: orthotropicK inverts [2 c11, c12; c12, 2 c22]', () => {
    const { c11, c12, c22 } = plane.release;
    for (const [KI, KII] of [
      [1, 0],
      [0, 1],
      [1.3, -0.4],
    ] as const) {
      const [m1, m2] = [2 * c11 * KI + c12 * KII, c12 * KI + 2 * c22 * KII];
      const [rI, rII] = orthotropicK(plane, m1, m2, false);
      expect(rI).toBeCloseTo(KI, 12);
      expect(rII).toBeCloseTo(KII, 12);
    }
    expect(orthotropicK(plane, 2 * c11, 0, true)[0]).toBeCloseTo(2, 12);
  });

  it('Hooke inverts the compliance', () => {
    const { strain, stress } = orthotropicAux(plane, 'I', 0.2, 0.3);
    const back = orthotropicHooke(plane, strain[0], strain[1], strain[2]);
    back.forEach((value, i) => expect(value).toBeCloseTo(stress[i] ?? 0, 10));
  });
});

describe('isotropic limit', () => {
  const E = 210000;
  const nu = 0.3;
  const G = E / (2 * (1 + nu));
  const nearly = (delta: number): OrthotropicConstants => ({
    E1: E,
    E2: E * (1 + delta),
    E3: E,
    nu12: nu,
    nu13: nu,
    nu23: nu * (1 + delta),
    G12: G * (1 - delta),
    G13: G,
    G23: G,
  });

  it.each(['plane_stress', 'plane_strain'] as const)(
    'the %s fields tend to the Williams fields linearly in the perturbation, to 1e-8 at 1e-9',
    (state) => {
      const material: Material2D = { E, nu, state };
      const errors = [1e-3, 1e-5, 1e-7, 1e-9].map((delta) => {
        const plane = planeOf(nearly(delta), state, 0);
        let worst = 0;
        for (const mode of ['I', 'II'] as const)
          for (const [x, y] of POINTS) {
            const ortho = orthotropicAux(plane, mode, x, y);
            const exact = auxField(mode, x, y, material);
            const scale = Math.hypot(...exact.stress);
            const strainScale = Math.hypot(...exact.strain);
            for (let i = 0; i < 3; i += 1) {
              worst = Math.max(worst, Math.abs((ortho.stress[i] ?? 0) - (exact.stress[i] ?? 0)) / scale);
              worst = Math.max(worst, Math.abs((ortho.strain[i] ?? 0) - (exact.strain[i] ?? 0)) / strainScale);
            }
            worst = Math.max(
              worst,
              Math.abs(ortho.du1 - exact.du1) / Math.hypot(exact.du1, exact.du2),
              Math.abs(ortho.du2 - exact.du2) / Math.hypot(exact.du1, exact.du2),
            );
          }
        return worst;
      });
      expect(errors[0]).toBeLessThan(1e-2);
      expect(errors[1]).toBeLessThan(1e-4);
      expect(errors[2]).toBeLessThan(1e-6);
      expect(errors[3]).toBeLessThan(1e-8);
      expect((errors[1] ?? 0) / (errors[0] ?? 1)).toBeLessThan(0.02);
      const plane = planeOf(nearly(1e-9), state, 0.9);
      expect(plane.release.c11 * effectiveModulus(material)).toBeCloseTo(1, 7);
      expect(plane.release.c22 * effectiveModulus(material)).toBeCloseTo(1, 7);
      expect(Math.abs(plane.release.c12) * effectiveModulus(material)).toBeLessThan(1e-7);
    },
  );
});

describe('orthotropic energy release coefficients', () => {
  it('match the closed forms of Sih, Paris & Irwin for axes along the crack (c11 = -a22/2 Im[(m1+m2)/(m1 m2)], c22 = a11/2 Im[m1+m2], c12 = 0)', () => {
    const plane = planeOf(PLY, 'plane_stress', 0);
    const [a11, a22, a12, a66] = [plane.compliance[0][0], plane.compliance[1][1], plane.compliance[0][1], plane.compliance[2][2]];
    // closed form of the biquadratic: mu^2 = -s with s the roots of a11 s^2 - (2 a12 + a66) s + a22 = 0
    const disc = Math.sqrt((2 * a12 + a66) ** 2 - 4 * a11 * a22);
    const [s1, s2] = [(2 * a12 + a66 + disc) / (2 * a11), (2 * a12 + a66 - disc) / (2 * a11)];
    const [b1, b2] = [Math.sqrt(s1), Math.sqrt(s2)];
    expect((plane.roots[0][1] * plane.roots[1][1]) / (b1 * b2) - 1).toBeCloseTo(0, 12);
    expect(plane.release.c11 / (((a22 / 2) * (b1 + b2)) / (b1 * b2)) - 1).toBeCloseTo(0, 12);
    expect(plane.release.c22 / ((a11 / 2) * (b1 + b2)) - 1).toBeCloseTo(0, 12);
    expect(Math.abs(plane.release.c12) / plane.release.c11).toBeLessThan(1e-12);
    expect(plane.aligned).toBe(true);
    expect(planeOf(PLY, 'plane_stress', 0.4).aligned).toBe(false);
  });

  it('refuses a stiffness that is not positive definite', () => {
    expect(orthotropicPlane({ ...PLY, nu12: 5 }, 'plane_stress', 0)).toEqual(expect.any(String));
    expect(orthotropicPlane({ ...PLY, E1: 0 }, 'plane_stress', 0)).toEqual(expect.any(String));
  });
});
