/**
 * Monotone cubic interpolation of tabulated curves (TR-HVC-10): Fritsch-Carlson (1980) Hermite tangents, so a monotone table stays monotone between its points and
 * the table points are reproduced exactly. Pure; arguments in any consistent units.
 * @invariant xs strictly increasing; evaluation outside [xs[0], xs.at(-1)] is clamped to the ends (callers check the range first)
 */

export type CurvePoint = readonly [number, number];

export interface MonotoneCurve {
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  readonly tangents: readonly number[];
}

/** Why `points` cannot form a curve (fewer than `minPoints`, non-finite or negative, x not strictly increasing), or null. */
export function curveProblem(points: readonly CurvePoint[], minPoints: number): string | null {
  if (points.length < minPoints) return `needs at least ${minPoints} points (got ${points.length})`;
  if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0)) return 'points must be finite and >= 0';
  for (let k = 1; k < points.length; k++)
    if (!((points[k] as CurvePoint)[0] > (points[k - 1] as CurvePoint)[0])) return 'flow must be strictly increasing';
  return null;
}

/** Fritsch-Carlson tangents of the points (end tangents = the end secants, 0 at a local extremum, limited to the circle alpha^2 + beta^2 <= 9). */
export function monotoneCubic(points: readonly CurvePoint[]): MonotoneCurve {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const n = xs.length;
  const secant = Array.from(
    { length: n - 1 },
    (_, k) => ((ys[k + 1] as number) - (ys[k] as number)) / ((xs[k + 1] as number) - (xs[k] as number)),
  );
  const tangents = Array.from({ length: n }, (_, k) => {
    if (k === 0) return secant[0] as number;
    if (k === n - 1) return secant[n - 2] as number;
    const [before, after] = [secant[k - 1] as number, secant[k] as number];
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  for (let k = 0; k < n - 1; k++) {
    const delta = secant[k] as number;
    if (delta === 0) {
      tangents[k] = 0;
      tangents[k + 1] = 0;
      continue;
    }
    const [alpha, beta] = [(tangents[k] as number) / delta, (tangents[k + 1] as number) / delta];
    const radius = alpha * alpha + beta * beta;
    if (radius > 9) {
      const tau = 3 / Math.sqrt(radius);
      tangents[k] = tau * alpha * delta;
      tangents[k + 1] = tau * beta * delta;
    }
  }
  return { xs, ys, tangents };
}

/** Value of `curve` at `x` (clamped to the table range). */
export function evaluateCurve(curve: MonotoneCurve, x: number): number {
  const last = curve.xs.length - 1;
  if (x <= (curve.xs[0] as number)) return curve.ys[0] as number;
  if (x >= (curve.xs[last] as number)) return curve.ys[last] as number;
  let k = 0;
  while (k < last - 1 && x > (curve.xs[k + 1] as number)) k++;
  const [x0, x1] = [curve.xs[k] as number, curve.xs[k + 1] as number];
  const [y0, y1] = [curve.ys[k] as number, curve.ys[k + 1] as number];
  const [m0, m1] = [curve.tangents[k] as number, curve.tangents[k + 1] as number];
  const h = x1 - x0;
  const t = (x - x0) / h;
  const [t2, t3] = [t * t, t * t * t];
  return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * h * m1;
}
