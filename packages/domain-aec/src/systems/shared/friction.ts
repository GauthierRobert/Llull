/**
 * Duct / pipe friction factors (systems 01 HVC §5, TR-S3P-03): Altshul-Tsal (ASHRAE Fundamentals duct design chapter, the design method) and Colebrook-White
 * (iterated, the reference it is compared with, |f_AT / f_CW - 1| <= 1.6 %, VC-HVC-02). Dimensionless; roughness and diameter in the same unit.
 * @invariant pure; Re > 0 and D > 0 (callers check); powers through `pow` (C1)
 */

import { pow } from '@lib/pow';

/** Altshul-Tsal: f' = 0.11 (eps / D + 68 / Re)^0.25; f = f' when f' >= 0.018, else 0.85 f' + 0.0028. */
export function altshulTsal(roughness: number, diameter: number, reynolds: number): number {
  const first = 0.11 * pow(roughness / diameter + 68 / reynolds, 0.25);
  return first >= 0.018 ? first : 0.85 * first + 0.0028;
}

/** Colebrook-White 1 / sqrt(f) = -2 log10(eps / (3.7 D) + 2.51 / (Re sqrt(f))), fixed-point iteration to 1e-12. */
export function colebrook(roughness: number, diameter: number, reynolds: number): number {
  let f = 0.02;
  for (let k = 0; k < 200; k++) {
    const term = -2 * Math.log10(roughness / (3.7 * diameter) + 2.51 / (reynolds * Math.sqrt(f)));
    const next = 1 / (term * term);
    if (Math.abs(next - f) < 1e-12) return next;
    f = next;
  }
  return f;
}
