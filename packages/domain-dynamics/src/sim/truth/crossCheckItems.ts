/** The independent-engine cross-check of check_motion_truth (PHY-23 FR-DRV-18, TR-DRV-26): the same model on the reference engine, joint series compared. */

import type { CheckThreshold } from '@core/model/checkResult';
import { type ReviewItem, reviewItem } from '@core/model/reviewEnvelope';
import { hypotOf } from '@lib/hypotOf';
import type { RunData } from '../runData';

/** rad (or m): joint series of an open chain agree to this between two engines (VC-DRV-31; the base step's own error is part of the difference). */
const OPEN_CHAIN_TOLERANCE = 1e-6;
/** rad (or m): with loop closures (the MuJoCo closure is soft, the reference closure hard). */
const LOOP_TOLERANCE = 1e-4;
/** Beyond this multiple of the tolerance the disagreement is a failure, not a warning. */
const FAIL_FACTOR = 10;

/** Steps the reference engine may take: it costs about 5 to 20 times a MuJoCo step, so longer runs are not cross-checked. */
const MAX_REFERENCE_STEPS = 200_000;

/** Why the reference run is not attempted (a named not_run item), or null within the budget. */
export function referenceBudgetItem(base: RunData): ReviewItem | null {
  const steps = Math.round(base.duration / base.timestep);
  if (steps <= MAX_REFERENCE_STEPS) return null;
  return reviewItem('dynamics', 'DRV_ENGINE_CROSSCHECK', 'not_run', [], 'Cross-check a shorter `duration` or a larger `timestep`.', {
    unverified: true,
    note: `the run has ${steps} steps at dt ${base.timestep} s, above the reference engine budget of ${MAX_REFERENCE_STEPS} steps (it costs several times a MuJoCo run)`,
  });
}

const fix =
  "Re-run with a smaller timestep (the difference includes MuJoCo's step error), check the model for features one engine treats differently, or rely on the stored measurements.";

/** Angle (rad) of the relative rotation between two unit quaternions [w, x, y, z]; NaN when either is not finite. */
function rotationAngle(a: readonly number[] | undefined, b: readonly number[] | undefined): number {
  if (a === undefined || b === undefined || a.length !== 4 || b.length !== 4) return Number.NaN;
  const [aw, ax, ay, az] = a as readonly [number, number, number, number];
  const [bw, bx, by, bz] = b as readonly [number, number, number, number];
  // q_a^-1 q_b
  const w = aw * bw + ax * bx + ay * by + az * bz;
  const x = aw * bx - ax * bw - ay * bz + az * by;
  const y = aw * by + ax * bz - ay * bw - az * bx;
  const z = aw * bz - ax * by + ay * bx - az * bw;
  return 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w));
}

interface Worst {
  value: number;
  joint: string;
  timeS: number;
  compared: number;
}

/** Largest deviation of one free-body quantity over the compared samples, with where it was. */
interface Extreme {
  value: number;
  timeS: number;
}

interface FreeBodyDeviation {
  readonly position: Extreme;
  readonly orientation: Extreme;
}

/** Keeps the larger of two extremes; a NaN, once seen, stays (the item fails). */
const larger = (current: Extreme, value: number, timeS: number): Extreme =>
  !(value <= current.value) && !Number.isNaN(current.value) ? { value, timeS } : current;

/** Position (m) and orientation (rad) deviation of one free body: over the whole sampled track when both runs carry it, else at the final pose. */
function freeBodyDeviation(
  body: NonNullable<RunData['freeBodies']>[string],
  counterpart: NonNullable<RunData['freeBodies']>[string],
  times: readonly number[],
  otherTimes: readonly number[],
  metresPerUnit: number,
): FreeBodyDeviation | null {
  const [track, other] = [body.track, counterpart.track];
  const gap = (a: readonly number[], b: readonly number[]): number =>
    hypotOf(a.map((value, k) => (value - (b[k] ?? Number.NaN)) * metresPerUnit));
  const endTime = times[times.length - 1] ?? 0;
  if (track === undefined || other === undefined)
    return {
      position: { value: gap(body.finalPosition, counterpart.finalPosition), timeS: endTime },
      orientation: { value: rotationAngle(body.finalOrientation, counterpart.finalOrientation), timeS: endTime },
    };
  if (track.position.length !== other.position.length || track.orientation.length !== other.orientation.length) return null;
  if (otherTimes.length !== times.length || otherTimes.some((t, k) => !(Math.abs(t - (times[k] ?? Number.NaN)) <= 1e-9))) return null;
  let position: Extreme = { value: 0, timeS: 0 };
  let orientation: Extreme = { value: 0, timeS: 0 };
  track.position.forEach((p, k) => {
    position = larger(position, gap(p, other.position[k] ?? []), times[k] ?? 0);
  });
  track.orientation.forEach((q, k) => {
    orientation = larger(orientation, rotationAngle(q, other.orientation[k]), times[k] ?? 0);
  });
  return { position, orientation };
}

/** The larger of the extreme seen so far and this body's (a NaN, once seen, stays), with the body that owns it. */
function keepLarger(seen: Extreme & { id: string }, now: Extreme, id: string): Extreme & { id: string } {
  const kept = larger(seen, now.value, now.timeS);
  return kept === seen ? seen : { ...kept, id };
}

interface Comparison extends Worst {
  /** Worst free-body position (m) and orientation (rad) deviation over the track, with the body and time, when a free body was compared. */
  freeBodies?: { position: Extreme & { id: string }; orientation: Extreme & { id: string } };
}

/** Largest absolute difference of the joint position series of two runs on the same sample grid, and of the position (m) and orientation (rad) of every free body over the whole track, with where it was. */
function worstDifference(base: RunData, other: RunData, metresPerUnit: number): Comparison | null {
  const a = base.series;
  const b = other.series;
  if (a === undefined || b === undefined) return null;
  let worst: Comparison = { value: 0, joint: '', timeS: 0, compared: 0 };
  for (const [joint, series] of Object.entries(a.jointPosition)) {
    const counterpart = b.jointPosition[joint];
    if (counterpart === undefined || counterpart.length !== series.length) return null;
    worst = { ...worst, compared: worst.compared + 1 };
    series.forEach((value, k) => {
      const difference = Math.abs(value - (counterpart[k] ?? Number.NaN));
      if (!(difference <= worst.value) && !Number.isNaN(worst.value))
        worst = { ...worst, value: difference, joint, timeS: a.times[k] ?? 0 };
    });
  }
  for (const [id, body] of Object.entries(base.freeBodies ?? {})) {
    const counterpart = other.freeBodies?.[id];
    if (counterpart === undefined) return null;
    const deviation = freeBodyDeviation(body, counterpart, a.times, b.times, metresPerUnit);
    if (deviation === null) return null;
    worst = { ...worst, compared: worst.compared + 2 };
    for (const extreme of [deviation.position, deviation.orientation])
      if (!(extreme.value <= worst.value) && !Number.isNaN(worst.value))
        worst = { ...worst, value: extreme.value, joint: id, timeS: extreme.timeS };
    const seen = worst.freeBodies ?? { position: { value: 0, timeS: 0, id }, orientation: { value: 0, timeS: 0, id } };
    worst.freeBodies = {
      position: keepLarger(seen.position, deviation.position, id),
      orientation: keepLarger(seen.orientation, deviation.orientation, id),
    };
  }
  return worst.compared === 0 ? null : worst;
}

/** DRV_ENGINE_CROSSCHECK: the reference run's joint series against the base run's, or why the comparison did not run. */
export function crossCheckItems(base: RunData, reference: RunData | string, metresPerUnit = 1): ReviewItem[] {
  if (typeof reference === 'string')
    return [
      reviewItem(
        'dynamics',
        'DRV_ENGINE_CROSSCHECK',
        'not_run',
        [],
        'Remove what the reference engine cannot model (see the note), or rely on the timestep study.',
        { unverified: true, note: `the reference engine did not run the model: ${reference}` },
      ),
    ];
  const closed = base.loops !== undefined && base.loops.count > 0;
  const tolerance = closed ? LOOP_TOLERANCE : OPEN_CHAIN_TOLERANCE;
  const worst = worstDifference(base, reference, metresPerUnit);
  if (worst === null)
    return [
      reviewItem('dynamics', 'DRV_ENGINE_CROSSCHECK', 'not_run', [], fix, {
        unverified: true,
        note: 'the two runs have no comparable joint series (different samples or joints)',
      }),
    ];
  const status = worst.value <= tolerance ? 'pass' : worst.value <= FAIL_FACTOR * tolerance ? 'warn' : 'fail';
  const threshold: CheckThreshold = {
    value: tolerance,
    unit: 'rad (or m) largest joint position difference',
    source: closed
      ? 'VC-DRV-31: 1e-4 with loop closures (soft closure on MuJoCo, hard on the reference engine)'
      : 'VC-DRV-31: 1e-6 for an open chain',
    grade: 'C',
    defaulted: true,
  };
  return [
    reviewItem('dynamics', 'DRV_ENGINE_CROSSCHECK', status, worst.joint === '' ? [] : [worst.joint], status === 'pass' ? 'None.' : fix, {
      values: {
        worstDifference: worst.value,
        atTimeS: worst.timeS,
        jointsCompared: worst.compared,
        ...(worst.freeBodies === undefined
          ? {}
          : {
              freeBodyPositionDeviationM: worst.freeBodies.position.value,
              freeBodyPositionAtTimeS: worst.freeBodies.position.timeS,
              freeBodyOrientationDeviationRad: worst.freeBodies.orientation.value,
              freeBodyOrientationAtTimeS: worst.freeBodies.orientation.timeS,
            }),
      },
      threshold,
      note: `${base.engine} at dt ${base.timestep} s against ${reference.engine} over ${base.samples} samples`,
    }),
  ];
}
