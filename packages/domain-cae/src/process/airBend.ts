/**
 * Fibre-averaged closed form of a 3-point air bend (PHY-16 §13.5.1): the loaded moment of a simply supported strip under a central punch force P is linear,
 * M(x) = M0 (1 - x/a) (x = distance from the punch line, a = punch-to-support distance, M0 = P a / 2 per unit width, small-rotation statics). Each section follows
 * the moment-curvature law of springback.ts (elastic-perfectly plastic or linear isotropic hardening, plane-strain or uniaxial effective properties), so the loaded
 * curvature is k(x) = M^-1(M(x)); elastic unloading removes M(x): k_f(x) = k(x) - M(x)/(E' I). Curvature is integrated along the mid-surface fibre (arc length unchanged)
 * and the loaded / released fibres are fitted by the same circle fit as fe_springback_report (arcFit.ts). Constant M reduces to the local form of springback.ts.
 * Lengths mm, stresses MPa, moments per unit width (N).
 */

import type { Vec3 } from '@core/model/vectors';
import { fitArc } from './arcFit';
import { bendingMoment } from './springback';

export interface AirBendSection {
  /** Thickness T (mm). */
  readonly thickness: number;
  /** Effective modulus E', yield Y', tangent E_t' (MPa), the stress state already applied (springback.ts effectiveProperties / effectiveTangent). */
  readonly E: number;
  readonly Y: number;
  readonly tangent: number;
  /** Punch line to support distance a (mm), > 0. */
  readonly punchToSupport: number;
  /** Distance of every fibre node from the punch line along the strip (mm), strictly increasing, within [0, a]. */
  readonly offsets: readonly number[];
}

interface AirBendShape {
  readonly radius: number;
  /** Angle the fibre turns through about the fitted centre (radians, positive). */
  readonly angleRad: number;
}

export type AirBendSolution =
  | {
      readonly kind: 'solved';
      /** Curvature at the punch line (1/mm) and the moment there (N). */
      readonly peakCurvature: number;
      readonly peakMoment: number;
      readonly loaded: AirBendShape;
      readonly released: AirBendShape | 'straight';
    }
  | { readonly kind: 'elastic' }
  | { readonly kind: 'unreachable'; readonly tightestRadius: number }
  | { readonly kind: 'fit_failed' };

/** Sub-steps of the curvature integration inside one node interval. */
const SUBSTEPS = 32;
const INVERSE_ITERATIONS = 100;
const CALIBRATION_ITERATIONS = 100;
const RADIUS_MATCH = 1e-6;
/** Peak curvature bracket: just above first yield up to R = T/2 (the section is plastic to the mid-surface). */
const YIELD_MARGIN = 1e-9;

/** Element `i` of an array whose length the caller has already checked (indices are loop-bounded). */
const valueAt = (values: ArrayLike<number>, i: number): number => values[i] as number;

const FIBRE_PLANE: Vec3 = [0, 0, 1];

/** Curvature k <= `upper` with bendingMoment(k) = `moment`, by bisection of the strictly increasing moment-curvature law. */
function curvatureForMoment(moment: number, upper: number, section: AirBendSection): number {
  let [lo, hi] = [0, upper];
  for (let i = 0; i < INVERSE_ITERATIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (bendingMoment(mid, section.thickness, section.E, section.Y, section.tangent) < moment) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Positions (z = 0) of the fibre nodes for a curvature profile sampled on the sub-step grid: trapezoid on the angle, midpoint on the position. */
function trace(offsets: readonly number[], grid: Float64Array, curvature: Float64Array): Vec3[] {
  const points: Vec3[] = [[0, 0, 0]];
  let [theta, x, y] = [0, 0, 0];
  let index = 0;
  for (let i = 1; i < offsets.length; i += 1) {
    for (let j = 0; j < SUBSTEPS; j += 1) {
      const h = valueAt(grid, index + 1) - valueAt(grid, index);
      const next = theta + (h * (valueAt(curvature, index) + valueAt(curvature, index + 1))) / 2;
      const mid = (theta + next) / 2;
      x += h * Math.cos(mid);
      y += h * Math.sin(mid);
      theta = next;
      index += 1;
    }
    index += 1;
    points.push([x, y, 0]);
  }
  return points;
}

/**
 * The sub-step grid (distance from the punch line): every node interval cut in SUBSTEPS, the interval ends repeated as the next start. The interval that starts at
 * the punch line is graded (x = x0 + dx t^2): the elastic-perfectly plastic curvature k ~ x^-1/2 there is integrable but a uniform trapezoid is mesh dependent (the
 * substitution makes the integrand constant).
 */
function gridOf(offsets: readonly number[]): Float64Array {
  const grid = new Float64Array((offsets.length - 1) * (SUBSTEPS + 1));
  for (let i = 1; i < offsets.length; i += 1) {
    const [from, to] = [valueAt(offsets, i - 1), valueAt(offsets, i)];
    for (let j = 0; j <= SUBSTEPS; j += 1) {
      const t = j / SUBSTEPS;
      grid[(i - 1) * (SUBSTEPS + 1) + j] = from + (to - from) * (from === 0 ? t * t : t);
    }
  }
  return grid;
}

interface Profile {
  readonly loaded: Float64Array;
  readonly released: Float64Array;
  readonly peakMoment: number;
}

/** Loaded and released curvature on the grid for the peak curvature `peak` at the punch line. */
function profileFor(section: AirBendSection, grid: Float64Array, peak: number): Profile {
  const { thickness: T, E, Y, tangent, punchToSupport } = section;
  const peakMoment = bendingMoment(peak, T, E, Y, tangent);
  const stiffness = (E * (T * T * T)) / 12;
  const yieldCurvature = (2 * Y) / (E * T);
  const loaded = new Float64Array(grid.length);
  const released = new Float64Array(grid.length);
  grid.forEach((at, index) => {
    const moment = peakMoment * (1 - at / punchToSupport);
    const k = curvatureForMoment(moment, peak, section);
    loaded[index] = k;
    released[index] = k <= yieldCurvature ? 0 : Math.max(0, k - moment / stiffness);
  });
  return { loaded, released, peakMoment };
}

const fitShape = (points: readonly Vec3[]): AirBendShape | 'straight' | null => {
  const fit = fitArc(points, FIBRE_PLANE);
  return fit === null || fit === 'straight' ? fit : { radius: fit.radius, angleRad: Math.abs(fit.angleRad) };
};

/**
 * The air-bend closed form calibrated to a measured loaded fibre: the peak curvature at the punch line is the one whose loaded fibre (same node offsets) has the
 * circle-fit radius `loadedRadius` (the fitted formed radius of the FE run), then the released fibre is fitted the same way.
 * @invariant bisection over the peak curvature in (k_y, 2/T]; elastic when `loadedRadius` is above the radius at first yield; unreachable below the one at R = T/2
 * @invariant a closed-form release with no plastic section (every released curvature exactly 0) is `'straight'`
 * @failure fewer than 3 offsets, non-increasing offsets, offsets outside [0, a], non-positive section values -> `fit_failed` (the command refuses these earlier)
 */
export function solveAirBend(section: AirBendSection, loadedRadius: number): AirBendSolution {
  const { offsets, thickness: T, E, Y, punchToSupport } = section;
  const valid =
    offsets.length >= 3 &&
    offsets.every(
      (value, i) => Number.isFinite(value) && value >= 0 && value <= punchToSupport && (i === 0 || value > valueAt(offsets, i - 1)),
    ) &&
    [T, E, Y, punchToSupport, loadedRadius].every((value) => Number.isFinite(value) && value > 0) &&
    Number.isFinite(section.tangent) &&
    section.tangent >= 0;
  if (!valid) return { kind: 'fit_failed' };
  const rebased = offsets.map((value) => value - valueAt(offsets, 0));
  const grid = gridOf(offsets);
  const loadedRadiusAt = (peak: number): number | null => {
    const fit = fitShape(trace(rebased, grid, profileFor(section, grid, peak).loaded));
    return fit === null || fit === 'straight' ? null : fit.radius;
  };
  const lowPeak = ((2 * Y) / (E * T)) * (1 + YIELD_MARGIN);
  const highPeak = 2 / T;
  const [atLow, atHigh] = [loadedRadiusAt(lowPeak), loadedRadiusAt(highPeak)];
  if (atLow === null || atHigh === null) return { kind: 'fit_failed' };
  if (loadedRadius >= atLow) return { kind: 'elastic' };
  if (loadedRadius < atHigh) return { kind: 'unreachable', tightestRadius: atHigh };
  let [lo, hi] = [lowPeak, highPeak];
  for (let i = 0; i < CALIBRATION_ITERATIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    const radius = loadedRadiusAt(mid);
    if (radius === null) return { kind: 'fit_failed' };
    if (radius > loadedRadius) lo = mid;
    else hi = mid;
  }
  const peak = 0.5 * (lo + hi);
  const profile = profileFor(section, grid, peak);
  const loaded = fitShape(trace(rebased, grid, profile.loaded));
  const released = fitShape(trace(rebased, grid, profile.released));
  if (loaded === null || loaded === 'straight' || released === null || Math.abs(loaded.radius - loadedRadius) > RADIUS_MATCH * loadedRadius)
    return { kind: 'fit_failed' };
  return { kind: 'solved', peakCurvature: peak, peakMoment: profile.peakMoment, loaded, released };
}
