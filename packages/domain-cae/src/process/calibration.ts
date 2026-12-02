/**
 * PHY-16 PRC §5.3 / §13.6: the pure secant of the inherent-strain calibration. The distortion u of a coupon is linear in the strain scale s of
 * epsilon* = s (rx, ry, rz) up to the layer activation on the deformed stack, and u(0) = 0 (no strain, no distortion): the origin is a free first
 * point, so the secant lands on the root after ONE solve when the response is linear and in 2 to 3 otherwise. The host runs the solves; this module
 * only decides the next scale, whether the fit converged and why it cannot.
 */

import { significantNumber } from '@lib/compactNumber';

/** Most solves of one calibration (the secant needs 2 to 3; more means the response is not the near-linear one this fit assumes). */
export const MAX_CALIBRATION_SOLVES = 6;
/** Relative residual |u - measured| / |measured| a fit must reach unless the caller names another tolerance. */
export const DEFAULT_CALIBRATION_TOLERANCE = 1e-3;
/** First trial = this fraction of the bound of larger magnitude (inside the bounds, away from the origin where the secant has no slope). */
const FIRST_TRIAL_FRACTION = 0.5;
/** A slope below this share of measured / largest |bound| cannot reach the measurement inside the bounds: the probe does not respond. */
const MIN_RESPONSE = 1e-6;
/** A secant step below this share of the largest |bound| is no progress (the scale cannot move at the precision of the reading). */
const MIN_PROGRESS = 1e-12;

export interface CalibrationTrial {
  readonly scale: number;
  /** The probe reading of the solve at `scale`, in the analysis length unit. */
  readonly value: number;
}

export interface CalibrationInput {
  /** The measured probe value, analysis length unit. */
  readonly target: number;
  readonly bounds: { readonly min: number; readonly max: number };
  readonly tolerance: number;
  readonly trials: readonly CalibrationTrial[];
}

type CalibrationCode = 'PRC_CALIBRATION_OUT_OF_BOUNDS' | 'PRC_CALIBRATION_NO_SENSITIVITY' | 'PRC_CALIBRATION_NOT_CONVERGED';

export type CalibrationStep =
  | { readonly kind: 'solve'; readonly scale: number; readonly iteration: number }
  | { readonly kind: 'done'; readonly scale: number; readonly residual: number; readonly relative: number; readonly iterations: number }
  | { readonly kind: 'refused'; readonly code: CalibrationCode; readonly message: string };

const sig = (value: number): string => significantNumber(value, 6);
const refuse = (code: CalibrationCode, message: string): CalibrationStep => ({ kind: 'refused', code, message });

/** The scale of the first solve: half the bound of larger magnitude when 0 is inside the bounds, else their midpoint (always inside). */
function firstScale(bounds: CalibrationInput['bounds']): number {
  if (bounds.min >= 0 || bounds.max <= 0) return (bounds.min + bounds.max) / 2;
  const larger = Math.abs(bounds.max) >= Math.abs(bounds.min) ? bounds.max : bounds.min;
  return larger * FIRST_TRIAL_FRACTION;
}

/** Secant through the last trial and the one before it (the origin (0, 0) for the first trial). */
function secantRoot(input: CalibrationInput): { readonly root: number } | CalibrationStep {
  const { trials, target, bounds } = input;
  const last = trials[trials.length - 1] as CalibrationTrial;
  const before = trials.length >= 2 ? (trials[trials.length - 2] as CalibrationTrial) : { scale: 0, value: 0 };
  const span = last.scale - before.scale;
  const slope = span === 0 ? 0 : (last.value - before.value) / span;
  const reach = Math.max(Math.abs(bounds.min), Math.abs(bounds.max));
  if (!Number.isFinite(slope) || Math.abs(slope) * reach < MIN_RESPONSE * Math.abs(target))
    return refuse(
      'PRC_CALIBRATION_NO_SENSITIVITY',
      `the probe reading does not respond to the strain scale (slope ${sig(slope)} per unit scale between ${sig(before.scale)} and ${sig(last.scale)}): it cannot reach ${sig(target)} inside the bounds`,
    );
  return { root: last.scale + (target - last.value) / slope };
}

/**
 * The secant root lies beyond `bound`, which is 0 or already solved. The root is bracketed inside the bounds only when a solved reading overshoots the target AND
 * a point inside the bounds undershoots it (a solved reading, or the origin when min <= 0 <= max): then the response is not monotone (no scale is asked twice);
 * otherwise the measurement is out of reach of the bounds (a linear response with its root outside them included).
 */
function beyondBound(input: CalibrationInput, bound: number): CalibrationStep {
  const { trials, target, bounds } = input;
  const overshoot = trials.find((trial) => (trial.value - target) * target > 0);
  const undershoot = trials.some((trial) => (trial.value - target) * target < 0) || (bounds.min <= 0 && bounds.max >= 0);
  if (bound !== 0 && overshoot !== undefined && undershoot)
    return refuse(
      'PRC_CALIBRATION_NOT_CONVERGED',
      `non-monotone response: the reading ${sig(overshoot.value)} at scale ${sig(overshoot.scale)} overshoots the measured ${sig(target)} while the secant points beyond ${sig(bound)}; the root is inside the bounds but the response is not near-linear in the strain scale`,
    );
  const atBound = trials.find((trial) => trial.scale === bound);
  return refuse(
    'PRC_CALIBRATION_OUT_OF_BOUNDS',
    `the measured value ${sig(target)} needs a strain scale beyond ${sig(bound)} (${atBound === undefined ? 'no strain, no distortion' : `reading ${sig(atBound.value)} at that bound`}): widen the bounds only if they are physical, else the model does not reproduce the measurement`,
  );
}

/**
 * The next action of the fit given the solves so far.
 * @invariant deterministic; done when the last trial's relative residual <= tolerance; a root beyond the bounds is solved once AT the bound before it is
 *   refused as outside; never more than MAX_CALIBRATION_SOLVES solves
 */
export function calibrationStep(input: CalibrationInput): CalibrationStep {
  const { trials, target, bounds, tolerance } = input;
  const last = trials[trials.length - 1];
  if (last === undefined) return { kind: 'solve', scale: firstScale(bounds), iteration: 1 };
  const residual = last.value - target;
  const relative = Math.abs(residual) / Math.abs(target);
  if (relative <= tolerance) return { kind: 'done', scale: last.scale, residual, relative, iterations: trials.length };
  if (trials.length >= MAX_CALIBRATION_SOLVES)
    return refuse(
      'PRC_CALIBRATION_NOT_CONVERGED',
      `${trials.length} solves left a relative residual of ${sig(relative)} at scale ${sig(last.scale)} (tolerance ${sig(tolerance)}): the response is not near-linear in the strain scale`,
    );
  const secant = secantRoot(input);
  if (!('root' in secant)) return secant;
  const { root } = secant;
  if (root < bounds.min || root > bounds.max) {
    const bound = root < bounds.min ? bounds.min : bounds.max;
    if (bound === 0 || trials.some((trial) => trial.scale === bound)) return beyondBound(input, bound);
    return { kind: 'solve', scale: bound, iteration: trials.length + 1 };
  }
  if (trials.some((trial) => Math.abs(root - trial.scale) <= MIN_PROGRESS * Math.max(Math.abs(bounds.min), Math.abs(bounds.max))))
    return refuse(
      'PRC_CALIBRATION_NOT_CONVERGED',
      `the secant made no progress at scale ${sig(last.scale)} with a relative residual of ${sig(relative)}`,
    );
  return { kind: 'solve', scale: root, iteration: trials.length + 1 };
}
