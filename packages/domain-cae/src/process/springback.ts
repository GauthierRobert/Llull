/**
 * Springback of a sheet bend (PHY-16 §5.1, identical to validation/generate_prc_reference.py): rectangular section in pure bending, elastic-perfectly plastic
 * (tangent modulus 0) or, opt-in, with linear isotropic hardening sigma = Y + E_t (eps - Y/E) (§13.7: R_i/R_f = (1 - r)(4u^3 - 3u + 1), r = E_t/E);
 * no Bauschinger effect, no thinning. Lengths mm, stresses MPa, angles degrees.
 * Source: moment-curvature relation + elastic unloading, derived in the generator; the closed form is the one attributed to Gardiner (1957, S3 of
 * validation/sources.md: the citation is not fetched, the form is derived, not copied).
 */

export type StressState = 'uniaxial' | 'plane_strain';

/** Effective modulus and yield of the bend: uniaxial as given; plane strain E' = E/(1 - nu^2), Y' = 2Y/sqrt(3). */
export function effectiveProperties(
  E: number,
  Y: number,
  nu: number | null,
  state: StressState,
): { readonly E: number; readonly Y: number } {
  if (state === 'uniaxial' || nu === null) return { E, Y };
  return { E: E / (1 - nu * nu), Y: (2 * Y) / Math.sqrt(3) };
}

/**
 * Effective tangent modulus E_t' of the bend. Uniaxial: E_t as given. Plane strain (§13.7): the hardening law is stated on the equivalent stress, sigma_eq = Y + H eps_eq^p with
 * the plastic modulus H = E E_t/(E - E_t); plastic incompressibility with eps_z = 0 gives sigma_x = (2/sqrt(3)) sigma_eq and eps_eq^p = (2/sqrt(3)) eps_x^p, so the plastic modulus
 * of sigma_x against eps_x^p is H' = 4H/3 (the same derivation as Y' = 2Y/sqrt(3)); in series with the elastic E' = E/(1 - nu^2): E_t' = E' H'/(E' + H'). E_t = 0 gives exactly 0.
 */
export function effectiveTangent(E: number, tangent: number, nu: number | null, state: StressState): number {
  if (state === 'uniaxial' || nu === null || tangent === 0) return tangent;
  const plastic = (4 / 3) * ((E * tangent) / (E - tangent));
  const elastic = E / (1 - nu * nu);
  return (elastic * plastic) / (elastic + plastic);
}

/** The inside radius at and above which the outer fibre never yields: R = E T / (2 Y) (u = 1/2). */
export const elasticLimitRadius = (E: number, T: number, Y: number): number => (0.5 * E * T) / Y;

/** u = R_i Y / (E T), the dimensionless load of the bend (< 1/2 yields). */
export const loadingParameter = (Ri: number, T: number, E: number, Y: number): number => (Ri * Y) / (E * T);

/** R_i / R_f = (1 - r)(4u^3 - 3u + 1), r = E_t'/E' (closed form, u < 1/2); r = 0 (default) is the elastic-perfectly plastic 4u^3 - 3u + 1. */
export const gardinerRatio = (u: number, tangentRatio = 0): number => (1 - tangentRatio) * (4 * u * u * u - 3 * u + 1);

/**
 * Bending moment per unit width (N, with E, Y, E_t' in MPa and T in mm) of a rectangular section at curvature `k` (1/mm): elastic E' I k up to k_y = 2Y/(E T), then
 * M = (1 - r) M_ep + (2/3) E_t' k h^3, M_ep = (3/2)(Y T^2/6)(1 - (k_y/k)^2/3), h = T/2.
 * @invariant continuous at k_y and strictly increasing in k (so it is invertible by bisection); `tangent` 0 is the elastic-perfectly plastic moment
 */
export function bendingMoment(k: number, T: number, E: number, Y: number, tangent = 0): number {
  const ky = (2 * Y) / (E * T);
  if (k <= ky) return ((E * (T * T * T)) / 12) * k;
  const yieldMoment = (Y * T * T) / 6;
  const elasticPlastic = yieldMoment * 1.5 * (1 - (ky / k) ** 2 / 3);
  return tangent === 0 ? elasticPlastic : (1 - tangent / E) * elasticPlastic + (tangent * k * (T * T * T)) / 12;
}

/**
 * Formed radius from the moment-curvature path; `Infinity` when the bend does not yield (k_i <= k_y) or unloads past straight. `tangent` is E_t' (MPa, same
 * stress state as E and Y, 0 <= E_t' < E'): linear isotropic hardening, M = (1 - r) Y h^2 (1 - (k_y/k)^2/3) + (2/3) E_t' k h^3, h = T/2, r = E_t'/E'.
 */
export function formedRadius(Ri: number, T: number, E: number, Y: number, tangent = 0): number {
  const ki = 1 / Ri;
  const ky = (2 * Y) / (E * T);
  if (ki <= ky) return Infinity;
  const unloading = bendingMoment(ki, T, E, Y, tangent) / ((E * (T * T * T)) / 12);
  const kf = ki - unloading;
  return kf <= 0 ? Infinity : 1 / kf;
}

/** Formed angle: the mid-surface arc length is unchanged, theta_f (R_f + T/2) = theta_i (R_i + T/2). */
export const formedAngle = (thetaI: number, Ri: number, Rf: number, T: number): number => (thetaI * (Ri + T / 2)) / (Rf + T / 2);

/** Tool angle that gives `thetaF` after springback: theta_i = theta_f (R_f + T/2) / (R_i + T/2). */
export const toolAngle = (thetaF: number, Ri: number, Rf: number, T: number): number => (thetaF * (Rf + T / 2)) / (Ri + T / 2);

const BISECTION_ITERATIONS = 300;
const RADIUS_MATCH = 1e-9;
const BRACKET_RELATIVE_WIDTH = 1e-15;

/**
 * Sensitivity of the formed radius to the yield at fixed R_i: kappa = |d ln R_f / d ln Y| = 3u(2u + 1) / ((u + 1)(1 - 2u)), from R_f = R_i / ((1 - 2u)^2 (1 + u)), u = R_i Y/(E T).
 * A 1 % error of Y changes R_f by kappa %; the caller judges (there is no threshold).
 */
export const sensitivity = (u: number): number => (3 * u * (2 * u + 1)) / ((u + 1) * (1 - 2 * u));

/** Why no tool radius reproduces a target: its R_f lies below the search bracket (R_f(1e-6 T) >= target), or the bisection did not converge onto it. */
export type ToolRadiusFailure = 'below_bracket' | 'not_converged';

/**
 * Tool radius R_i whose formed radius is `targetRf`: bisection on the monotone map R_i -> R_f over (1e-6 T, targetRf), 300 iterations (TR-PRC-10).
 * R_f rises from 0 to infinity over u in (0, 1/2), so every target above the bracket floor is reachable; with hardening R_f = R_i/((1 - r) g(u)), the same monotone map scaled by 1/(1 - r).
 * @invariant success needs the final bracket (hi - lo) <= 1e-15 hi and |R_f(R_i) - target| <= 1e-9 target
 */
export function toolRadiusFor(targetRf: number, T: number, E: number, Y: number, tangent = 0): number | ToolRadiusFailure {
  let lo = 1e-6 * T;
  let hi = targetRf;
  if (!(formedRadius(lo, T, E, Y, tangent) < targetRf)) return 'below_bracket';
  for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (formedRadius(mid, T, E, Y, tangent) < targetRf) lo = mid;
    else hi = mid;
  }
  const Ri = 0.5 * (lo + hi);
  const achieved = formedRadius(Ri, T, E, Y, tangent);
  const converged =
    hi - lo <= BRACKET_RELATIVE_WIDTH * hi && Number.isFinite(achieved) && Math.abs(achieved - targetRf) <= RADIUS_MATCH * targetRf;
  return converged ? Ri : 'not_converged';
}
