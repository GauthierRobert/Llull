/**
 * Springback of a sheet bend (PHY-16 §5.1, identical to validation/generate_prc_reference.py): elastic-perfectly plastic rectangular section in pure
 * bending, no hardening, no Bauschinger effect, no thinning. Lengths mm, stresses MPa, angles degrees.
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

/** The inside radius at and above which the outer fibre never yields: R = E T / (2 Y) (u = 1/2). */
export const elasticLimitRadius = (E: number, T: number, Y: number): number => (0.5 * E * T) / Y;

/** u = R_i Y / (E T), the dimensionless load of the bend (< 1/2 yields). */
export const loadingParameter = (Ri: number, T: number, E: number, Y: number): number => (Ri * Y) / (E * T);

/** R_i / R_f = 4u^3 - 3u + 1 (closed form, u < 1/2). */
export const gardinerRatio = (u: number): number => 4 * u * u * u - 3 * u + 1;

/** Formed radius from the moment-curvature path; `Infinity` when the bend does not yield (k_i <= k_y) or unloads past straight. */
export function formedRadius(Ri: number, T: number, E: number, Y: number): number {
  const ki = 1 / Ri;
  const ky = (2 * Y) / (E * T);
  if (ki <= ky) return Infinity;
  const yieldMoment = (Y * T * T) / 6;
  const moment = yieldMoment * 1.5 * (1 - (ky / ki) ** 2 / 3);
  const unloading = moment / ((E * (T * T * T)) / 12);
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
 * R_f rises from 0 to infinity over u in (0, 1/2), so every target above the bracket floor is reachable.
 * @invariant success needs the final bracket (hi - lo) <= 1e-15 hi and |R_f(R_i) - target| <= 1e-9 target
 */
export function toolRadiusFor(targetRf: number, T: number, E: number, Y: number): number | ToolRadiusFailure {
  let lo = 1e-6 * T;
  let hi = targetRf;
  if (!(formedRadius(lo, T, E, Y) < targetRf)) return 'below_bracket';
  for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (formedRadius(mid, T, E, Y) < targetRf) lo = mid;
    else hi = mid;
  }
  const Ri = 0.5 * (lo + hi);
  const achieved = formedRadius(Ri, T, E, Y);
  const converged =
    hi - lo <= BRACKET_RELATIVE_WIDTH * hi && Number.isFinite(achieved) && Math.abs(achieved - targetRf) <= RADIUS_MATCH * targetRf;
  return converged ? Ri : 'not_converged';
}
