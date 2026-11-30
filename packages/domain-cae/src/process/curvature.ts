/** Least-squares curvature of a beam-like part from displacement probes along its axis (PHY-16 `process_report`): u(s) = c0 + c1 s + (kappa / 2) s^2. */

import { maxOf } from '@lib/arrayExtrema';
import { powInt } from '@lib/powInt';

export interface CurvatureFit {
  /** Second derivative u'' of the quadratic fit (1 / length when u and s share a length unit). */
  readonly curvature: number;
  readonly slope: number;
  readonly offset: number;
  /** Root-mean-square of the residuals (length). */
  readonly residualRms: number;
  readonly points: number;
}

/** Determinant of the symmetric 3x3 matrix [[a, b, c], [b, c, d], [c, d, e]] (a Hankel matrix of power sums). */
const hankelDet = (a: number, b: number, c: number, d: number, e: number): number =>
  a * (c * e - d * d) - b * (b * e - c * d) + c * (b * d - c * c);

/**
 * Quadratic least-squares fit of displacement `u` over position `s` (same length unit), computed about the mean position and scaled by the span for conditioning.
 * @invariant exact for a parabola; null for fewer than 3 points, fewer than 3 distinct positions or any non-finite value
 */
export function fitCurvature(points: readonly { readonly s: number; readonly u: number }[]): CurvatureFit | null {
  if (points.length < 3 || points.some(({ s, u }) => !Number.isFinite(s) || !Number.isFinite(u))) return null;
  const mean = points.reduce((sum, p) => sum + p.s, 0) / points.length;
  const span = maxOf(points.map((p) => Math.abs(p.s - mean)));
  if (!(span > 0) || new Set(points.map((p) => p.s)).size < 3) return null;
  const scaled = points.map((p) => ({ t: (p.s - mean) / span, u: p.u }));
  const power = (n: number): number => scaled.reduce((sum, { t }) => sum + powInt(t, n), 0);
  const moment = (n: number): number => scaled.reduce((sum, { t, u }) => sum + u * powInt(t, n), 0);
  const [s0, s1, s2, s3, s4] = [points.length, power(1), power(2), power(3), power(4)];
  const [m0, m1, m2] = [moment(0), moment(1), moment(2)];
  const det = hankelDet(s0, s1, s2, s3, s4);
  if (!(Math.abs(det) > 1e-12)) return null;
  // Cramer's rule on [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]] (c0, c1, c2) = (m0, m1, m2).
  const c0 = (m0 * (s2 * s4 - s3 * s3) - s1 * (m1 * s4 - s3 * m2) + s2 * (m1 * s3 - s2 * m2)) / det;
  const c1 = (s0 * (m1 * s4 - s3 * m2) - m0 * (s1 * s4 - s3 * s2) + s2 * (s1 * m2 - m1 * s2)) / det;
  const c2 = (s0 * (s2 * m2 - m1 * s3) - s1 * (s1 * m2 - m1 * s2) + m0 * (s1 * s3 - s2 * s2)) / det;
  const squares = scaled.reduce((sum, { t, u }) => sum + (u - (c0 + c1 * t + c2 * t * t)) ** 2, 0);
  const centre = mean / span;
  return {
    curvature: (2 * c2) / (span * span),
    slope: (c1 - 2 * c2 * centre) / span,
    offset: c0 - c1 * centre + c2 * centre * centre,
    residualRms: Math.sqrt(squares / points.length),
    points: points.length,
  };
}
