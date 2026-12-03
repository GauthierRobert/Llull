/** Campbell arithmetic for speed-dependent modal frequencies (14 FLL-D25): a mode line f(rpm) piecewise linear between the swept speeds, against k.rpm/60. */

import { excitationHz, marginPct } from './campbellMath';

/** One mode followed over the sweep: speeds strictly increasing from 0 (the unspun point), frequencies in Hz at those speeds. */
export interface ModeCurve {
  readonly rpm: readonly number[];
  readonly hz: readonly number[];
}

/** Relative tolerance under which two roots of one mode line are the same crossing (a root exactly at a sweep point is found from both neighbouring segments). */
const SAME_ROOT = 1e-9;

/** Frequency of the mode line at `rpm` (linear between sweep points); null outside the swept range [0, last speed]. */
export function curveHz(curve: ModeCurve, rpm: number): number | null {
  const last = curve.rpm.length - 1;
  if (!(rpm >= (curve.rpm[0] ?? Number.NaN)) || rpm > (curve.rpm[last] ?? 0)) return null;
  const upper = Math.max(
    1,
    curve.rpm.findIndex((speed) => speed >= rpm),
  );
  const [r0, r1] = [curve.rpm[upper - 1] ?? Number.NaN, curve.rpm[upper] ?? Number.NaN];
  const [f0, f1] = [curve.hz[upper - 1] ?? Number.NaN, curve.hz[upper] ?? Number.NaN];
  return r1 > r0 ? f0 + ((f1 - f0) * (rpm - r0)) / (r1 - r0) : f0;
}

/**
 * Speeds in [low, high] where the mode line meets harmonic `harmonic`, rpm ascending: roots of g(rpm) = f(rpm) - k rpm / 60 per segment.
 * @invariant g is linear on each segment, so a segment with a sign change (or a zero at an end) has its root in closed form, exact at the sweep points; a tangent touch at a sweep point counts as a crossing (margin 0)
 */
export function sweepCrossings(curve: ModeCurve, harmonic: number, low: number, high: number): number[] {
  const gap = (index: number): number => (curve.hz[index] ?? Number.NaN) - excitationHz(harmonic, curve.rpm[index] ?? 0);
  const roots: number[] = [];
  for (let index = 0; index + 1 < curve.rpm.length; index += 1) {
    const [a, b] = [curve.rpm[index] ?? Number.NaN, curve.rpm[index + 1] ?? Number.NaN];
    const [ga, gb] = [gap(index), gap(index + 1)];
    if (ga === 0 || (ga < 0 && gb > 0) || (ga > 0 && gb < 0)) roots.push(ga === 0 ? a : a + ((b - a) * ga) / (ga - gb));
    else if (gb === 0 && index + 2 === curve.rpm.length) roots.push(b);
  }
  return roots
    .filter((root) => root > 0 && root >= low && root <= high)
    .filter((root, index, all) => index === 0 || root - (all[index - 1] ?? 0) > SAME_ROOT * Math.max(1, root));
}

export interface SweepBandMargin {
  /** Crossings inside the band, rpm ascending (empty when the line is not crossed). */
  readonly crossings: readonly number[];
  /** Smallest margin over the covered part of the band, percent: 0 at a crossing; null when no speed of the band is covered. */
  readonly minMarginPct: number | null;
  readonly atRpm: number | null;
  /** Reason the band is not fully covered by the swept range, else null. */
  readonly coverage: string | null;
}

/**
 * Smallest margin of the mode line against harmonic `harmonic` over the band [low, high], without extrapolating beyond the last swept speed.
 * @invariant |f - e| / e with f piecewise linear and e = k rpm / 60 is monotone on each segment between crossings (a + b rpm over rpm), so the minimum is 0 at a crossing, else at the band edges or a sweep point inside the band
 */
export function sweepBandMargin(curve: ModeCurve, harmonic: number, low: number, high: number): SweepBandMargin {
  const reach = curve.rpm[curve.rpm.length - 1] ?? 0;
  const top = Math.min(high, reach);
  const first = curve.rpm[0] ?? 0;
  const coverage =
    high > reach
      ? `the rpm band reaches ${high} rpm, above the swept range (last speed ${reach} rpm): sweep it further or narrow the band`
      : low < first
        ? `the rpm band starts at ${low} rpm, below the first speed of this line (${first} rpm): the whirl lines are solved at the swept speeds only, not at the unspun point, and are not extrapolated`
        : null;
  const bottom = Math.max(low, first);
  if (bottom > top) return { crossings: [], minMarginPct: null, atRpm: null, coverage };
  const crossings = sweepCrossings(curve, harmonic, bottom, top);
  const crossing = crossings[0];
  if (crossing !== undefined) return { crossings, minMarginPct: 0, atRpm: crossing, coverage };
  const candidates = [bottom, top, ...curve.rpm.filter((speed) => speed > bottom && speed < top)];
  let best: { margin: number; rpm: number } | null = null;
  for (const rpm of candidates) {
    const margin = marginPct(curveHz(curve, rpm) ?? Number.NaN, harmonic, rpm);
    if (margin !== null && (best === null || margin < best.margin)) best = { margin, rpm };
  }
  return { crossings, minMarginPct: best?.margin ?? null, atRpm: best?.rpm ?? null, coverage };
}
