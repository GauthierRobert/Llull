/**
 * Rectilinear-anisotropic plane elasticity for the interaction integral: reduced compliance in the crack frame, characteristic roots and the
 * Sih-Paris-Irwin auxiliary fields. Sources: Sih, Paris & Irwin (1965) Int. J. Fracture Mech. 1, 189-203; Lekhnitskii, Theory of Elasticity of an
 * Anisotropic Body; interaction integral with these fields: Kim & Paulino (2003) CMAME 192, 1463-1494 and Int. J. Numer. Meth. Engng 58, 1639-1657;
 * Wang, Yau & Corten (1980) Int. J. Fracture 16, 247-260 (M-integral, orthotropic energy release coefficients). These papers were NOT consulted
 * here: the formulas were written from the standard results and verified numerically (isotropic limit, field identities, contour J, the
 * textbook mode I / II energy release, real ccx centre crack); c12 is derived from the crack-closure integral.
 */

import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { cadd, cdiv, cmul, cscale, csqrt, csub, polynomialRoots, type Complex } from './complex';
import type { AuxField } from './williams';

type Triple = readonly [number, number, number];
export type Matrix3 = readonly [Triple, Triple, Triple];

export interface OrthotropicPlane {
  readonly state: 'plane_stress' | 'plane_strain';
  /** Reduced compliance in the crack frame: [e11, e22, gamma12] = A [s11, s22, s12] (plane stress: a_ij; plane strain: b_ij = a_ij - a_i3 a_j3 / a33). */
  readonly compliance: Matrix3;
  /** A^-1. */
  readonly stiffness: Matrix3;
  /** Roots mu_1, mu_2 (positive imaginary part) of a11 m^4 - 2 a16 m^3 + (2 a12 + a66) m^2 - 2 a26 m + a22 = 0, ordered by imaginary part. */
  readonly roots: readonly [Complex, Complex];
  /** J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2 (1 / stress). */
  readonly release: { readonly c11: number; readonly c12: number; readonly c22: number };
  /** True when a16 = a26 = 0 (material axes along the crack axes): the crack line is a symmetry line of the material. */
  readonly aligned: boolean;
}

const ALIGNED_TOLERANCE = 1e-9;

const rotateStress = ([s11, s22, s12]: Triple, c: number, s: number): Triple => [
  s11 * c * c + s22 * s * s + 2 * s12 * c * s,
  s11 * s * s + s22 * c * c - 2 * s12 * c * s,
  (s22 - s11) * c * s + s12 * (c * c - s * s),
];

/** Strain tensor [e1, e2, e12] given in the material axes, as [e11, e22, gamma12] in the crack frame (material axis 1 at angle psi from the crack axis). */
const rotateStrainBack = (e1: number, e2: number, e12: number, c: number, s: number): Triple => [
  e1 * c * c + e2 * s * s - 2 * e12 * c * s,
  e1 * s * s + e2 * c * c + 2 * e12 * c * s,
  2 * ((e1 - e2) * c * s + e12 * (c * c - s * s)),
];

const invert = (m: Matrix3): Matrix3 | null => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const [A, B, C] = [e * i - f * h, f * g - d * i, d * h - e * g];
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 0) || !Number.isFinite(det)) return null;
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
};

/**
 * Compliance of the 3D orthotropic law reduced to the plane, in the crack frame.
 * @invariant plane stress: a_ij from the in-plane block; plane strain (eps_33 = 0): b_ij = a_ij - a_i3 a_j3 / a33 with a_i3 the in-plane strain of a unit sigma_33 and a33 = 1 / E3 (material axis 3 = the out-of-plane axis)
 */
export function reducedCompliance(constants: OrthotropicConstants, state: OrthotropicPlane['state'], psi: number): Matrix3 {
  const [c, s] = [Math.cos(psi), Math.sin(psi)];
  const { E1, E2, E3, nu12, nu13, nu23, G12 } = constants;
  const column = (unit: Triple): Triple => {
    const [m1, m2, m12] = rotateStress(unit, c, s);
    const [e1, e2] = [m1 / E1 - (nu12 / E1) * m2, m2 / E2 - (nu12 / E1) * m1];
    return rotateStrainBack(e1, e2, m12 / (2 * G12), c, s);
  };
  const [k1, k2, k3] = [column([1, 0, 0]), column([0, 1, 0]), column([0, 0, 1])];
  const plain: Matrix3 = [
    [k1[0], k2[0], k3[0]],
    [k1[1], k2[1], k3[1]],
    [k1[2], k2[2], k3[2]],
  ];
  if (state === 'plane_stress') return plain;
  const out = rotateStrainBack(-nu13 / E1, -nu23 / E2, 0, c, s);
  const a33 = 1 / E3;
  const row = (i: 0 | 1 | 2): Triple => [
    plain[i][0] - (out[i] * out[0]) / a33,
    plain[i][1] - (out[i] * out[1]) / a33,
    plain[i][2] - (out[i] * out[2]) / a33,
  ];
  return [row(0), row(1), row(2)];
}

/**
 * Plane model of an orthotropic material in the crack frame.
 * @param psi angle of material axis 1 from the crack axis x1 (radians)
 * @failure singular / non-finite compliance, or characteristic roots that are not two conjugate pairs -> a reason string
 */
export function orthotropicPlane(
  constants: OrthotropicConstants,
  state: OrthotropicPlane['state'],
  psi: number,
): OrthotropicPlane | string {
  const compliance = reducedCompliance(constants, state, psi);
  const stiffness = invert(compliance);
  if (stiffness === null || compliance.some((row) => row.some((value) => !Number.isFinite(value))))
    return 'the reduced compliance of the orthotropic material is singular or not finite';
  const [a11, a22, a12] = [compliance[0][0], compliance[1][1], compliance[0][1]];
  if (!(a11 > 0) || !(a11 * a22 - a12 * a12 > 0) || !(stiffness[0][0] > 0) || !(stiffness[2][2] > 0))
    return 'the reduced compliance of the orthotropic material is not positive definite';
  const [a16, a26, a66] = [compliance[0][2], compliance[1][2], compliance[2][2]];
  const upper = polynomialRoots([a22, -2 * a26, 2 * a12 + a66, -2 * a16, a11])
    .filter((root) => root[1] > 0)
    .sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  const [mu1, mu2] = upper;
  if (upper.length !== 2 || mu1 === undefined || mu2 === undefined || upper.some((root) => !Number.isFinite(root[0] + root[1])))
    return 'the characteristic equation of the orthotropic material has no two roots with a positive imaginary part (stiffness not positive definite)';
  const sum: Complex = cadd(mu1, mu2);
  const product: Complex = cmul(mu1, mu2);
  const c11 = -(a22 / 2) * cdiv(sum, product)[1];
  const c12 = 0.5 * csub(cscale(product, a11), cdiv([a22, 0], product))[1];
  const c22 = (a11 / 2) * sum[1];
  return {
    state,
    compliance,
    stiffness,
    roots: [mu1, mu2],
    release: { c11, c12, c22 },
    aligned: Math.max(Math.abs(a16), Math.abs(a26)) <= ALIGNED_TOLERANCE * Math.sqrt(a11 * a22),
  };
}

/** In-plane stress [s11, s22, s12] of the strain [e11, e22, e12] (tensor shear strain) by the reduced stiffness. */
export function orthotropicHooke(plane: OrthotropicPlane, e11: number, e22: number, e12: number): readonly [number, number, number] {
  const [c0, c1, c2] = plane.stiffness;
  const g = 2 * e12;
  return [c0[0] * e11 + c0[1] * e22 + c0[2] * g, c1[0] * e11 + c1[1] * e22 + c1[2] * g, c2[0] * e11 + c2[1] * e22 + c2[2] * g];
}

/** Out-of-plane strain coupling of a plane-strain thermal field, k_i = -a_i3 / a33 along the material axes: [nu13 E3 / E1, nu23 E3 / E2]. */
export const outOfPlaneCoupling = (c: OrthotropicConstants): readonly [number, number] => [(c.nu13 * c.E3) / c.E1, (c.nu23 * c.E3) / c.E2];

/** Energy release rate J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2. */
export const orthotropicRelease = (plane: OrthotropicPlane, KI: number, KII: number): number =>
  plane.release.c11 * KI * KI + plane.release.c12 * KI * KII + plane.release.c22 * KII * KII;

/** [K_I, K_II] from the interaction integrals M1, M2 of the unit mode I / II auxiliary fields: [2 c11, c12; c12, 2 c22] K = M (`half`: mode I only, doubled). */
export function orthotropicK(plane: OrthotropicPlane, m1: number, m2: number, half: boolean): readonly [number, number] {
  const { c11, c12, c22 } = plane.release;
  if (half) return [(m1 / (2 * c11)) * 2, 0];
  const determinant = 4 * c11 * c22 - c12 * c12;
  return [(2 * c22 * m1 - c12 * m2) / determinant, (2 * c11 * m2 - c12 * m1) / determinant];
}

const INVERSE_ROOT_2PI = 1 / Math.sqrt(2 * Math.PI);

/**
 * Auxiliary field of unit mode I / II (K = 1) at the crack-frame point (x, y), r > 0: Sih-Paris-Irwin (1965) stresses and the x1-derivative of the displacement.
 * @invariant with z_k = x + mu_k y and the principal square root: s11 = Re[mu1 mu2 / (mu1 - mu2) (mu2 / sqrt z2 - mu1 / sqrt z1)] / sqrt(2 pi) (mode I; mode II and the other components by the same pattern);
 *   du_i / dx1 = Re[...(p_k or q_k) / sqrt z_k...] / sqrt(2 pi) with p_k = a11 mu_k^2 + a12 - a16 mu_k, q_k = a12 mu_k + a22 / mu_k - a26
 */
export function orthotropicAux(plane: OrthotropicPlane, mode: 'I' | 'II', x: number, y: number): AuxField {
  const [mu1, mu2] = plane.roots;
  const [w1, w2] = [cdiv([1, 0], csqrt(cadd([x, 0], cscale(mu1, y)))), cdiv([1, 0], csqrt(cadd([x, 0], cscale(mu2, y))))];
  const gap = csub(mu1, mu2);
  /** Re[(c1 / sqrt z1 + c2 / sqrt z2) / (mu1 - mu2)] / sqrt(2 pi). */
  const pair = (c1: Complex, c2: Complex): number => cdiv(cadd(cmul(c1, w1), cmul(c2, w2)), gap)[0] * INVERSE_ROOT_2PI;
  const neg = (c: Complex): Complex => [-c[0], -c[1]];
  const [a11, a22, a12, a16, a26] = [
    plane.compliance[0][0],
    plane.compliance[1][1],
    plane.compliance[0][1],
    plane.compliance[0][2],
    plane.compliance[1][2],
  ];
  const p = (mu: Complex): Complex => csub(cadd(cscale(cmul(mu, mu), a11), [a12, 0]), cscale(mu, a16));
  const q = (mu: Complex): Complex => csub(cadd(cscale(mu, a12), cdiv([a22, 0], mu)), [a26, 0]);
  const [p1, p2, q1, q2] = [p(mu1), p(mu2), q(mu1), q(mu2)];
  const product = cmul(mu1, mu2);
  const one: Complex = [1, 0];
  let stress: readonly [number, number, number];
  let du1: number;
  let du2: number;
  if (mode === 'I') {
    stress = [pair(neg(cmul(product, mu1)), cmul(product, mu2)), pair(neg(mu2), mu1), pair(product, neg(product))];
    du1 = pair(neg(cmul(mu2, p1)), cmul(mu1, p2));
    du2 = pair(neg(cmul(mu2, q1)), cmul(mu1, q2));
  } else {
    stress = [pair(neg(cmul(mu1, mu1)), cmul(mu2, mu2)), pair(neg(one), one), pair(mu1, neg(mu2))];
    du1 = pair(neg(p1), p2);
    du2 = pair(neg(q1), q2);
  }
  const [row0, row1, row2] = plane.compliance;
  const dot = (row: Triple): number => row[0] * stress[0] + row[1] * stress[1] + row[2] * stress[2];
  return { du1, du2, stress, strain: [dot(row0), dot(row1), dot(row2) / 2] };
}
