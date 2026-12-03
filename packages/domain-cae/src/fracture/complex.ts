/** Minimal complex arithmetic on [re, im] pairs: the anisotropic auxiliary fields and the characteristic roots need nothing more. */

import { pow } from '@lib/pow';

export type Complex = readonly [number, number];

export const cadd = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
export const csub = (a: Complex, b: Complex): Complex => [a[0] - b[0], a[1] - b[1]];
export const cmul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
export const cscale = (a: Complex, s: number): Complex => [a[0] * s, a[1] * s];

/** a / b (Smith's algorithm: no overflow of the squared modulus). */
export function cdiv(a: Complex, b: Complex): Complex {
  if (Math.abs(b[0]) >= Math.abs(b[1])) {
    const ratio = b[1] / b[0];
    const denominator = b[0] + b[1] * ratio;
    return [(a[0] + a[1] * ratio) / denominator, (a[1] - a[0] * ratio) / denominator];
  }
  const ratio = b[0] / b[1];
  const denominator = b[0] * ratio + b[1];
  return [(a[0] * ratio + a[1]) / denominator, (a[1] * ratio - a[0]) / denominator];
}

/** Principal square root (branch cut on the negative real axis; the sign of a zero imaginary part is positive). */
export function csqrt(a: Complex): Complex {
  const modulus = Math.hypot(a[0], a[1]);
  if (modulus === 0) return [0, 0];
  if (a[0] >= 0) {
    const re = Math.sqrt((modulus + a[0]) / 2);
    return [re, a[1] / (2 * re)];
  }
  const im = (a[1] < 0 ? -1 : 1) * Math.sqrt((modulus - a[0]) / 2);
  return [a[1] / (2 * im), im];
}

/** Roots of the polynomial sum coefficients[k] z^k (coefficients[degree] != 0): Weierstrass / Durand-Kerner iteration, then Newton polish. */
export function polynomialRoots(coefficients: readonly number[]): readonly Complex[] {
  const degree = coefficients.length - 1;
  const lead = coefficients[degree];
  if (degree < 1 || lead === undefined || !(Math.abs(lead) > 0)) return [];
  const monic = coefficients.map((value) => value / lead);
  const value = (z: Complex): Complex => monic.reduceRight<Complex>((sum, coefficient) => cadd(cmul(sum, z), [coefficient, 0]), [0, 0]);
  const slope = (z: Complex): Complex => {
    let sum: Complex = [0, 0];
    for (let k = degree; k >= 1; k -= 1) sum = cadd(cmul(sum, z), [k * (monic[k] ?? 0), 0]);
    return sum;
  };
  const radius = pow(Math.max(1e-300, Math.abs(monic[0] ?? 0)), 1 / degree);
  let roots: Complex[] = Array.from({ length: degree }, (_, k) => {
    const angle = 0.4 + (2 * Math.PI * k) / degree;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
  for (let iteration = 0; iteration < 2000; iteration += 1) {
    let change = 0;
    roots = roots.map((z, i) => {
      let denominator: Complex = [1, 0];
      roots.forEach((other, j) => {
        if (j !== i) denominator = cmul(denominator, csub(z, other));
      });
      const step = cdiv(value(z), denominator);
      change = Math.max(change, Math.hypot(step[0], step[1]) / Math.max(radius, Math.hypot(z[0], z[1])));
      return csub(z, step);
    });
    if (change < 1e-16) break;
  }
  return roots.map((z) => {
    const step = cdiv(value(z), slope(z));
    const next = csub(z, step);
    return Number.isFinite(next[0]) && Math.hypot(value(next)[0], value(next)[1]) <= Math.hypot(value(z)[0], value(z)[1]) ? next : z;
  });
}
