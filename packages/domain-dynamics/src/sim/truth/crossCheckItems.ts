/** The independent-engine cross-check of check_motion_truth (PHY-23 FR-DRV-18, TR-DRV-26): the same model on the reference engine, joint series compared. */

import type { CheckThreshold } from '@core/model/checkResult';
import { type ReviewItem, reviewItem } from '@core/model/reviewEnvelope';
import type { RunData } from '../runData';

/** rad (or m): joint series of an open chain agree to this between two engines (VC-DRV-31). */
const OPEN_CHAIN_TOLERANCE = 1e-6;
/** rad (or m): with loop closures (the MuJoCo closure is soft, the reference closure hard). */
const LOOP_TOLERANCE = 1e-4;
/** Beyond this multiple of the tolerance the disagreement is a failure, not a warning. */
const FAIL_FACTOR = 10;

const fix =
  'Run the timestep study (a smaller step), check the model for features one engine treats differently, or rely on the stored measurements.';

/** Largest absolute difference of the joint position series of two runs on the same sample grid, with where it was. */
function worstDifference(base: RunData, other: RunData): { value: number; joint: string; timeS: number; compared: number } | null {
  const a = base.series;
  const b = other.series;
  if (a === undefined || b === undefined) return null;
  let worst = { value: 0, joint: '', timeS: 0, compared: 0 };
  for (const [joint, series] of Object.entries(a.jointPosition)) {
    const counterpart = b.jointPosition[joint];
    if (counterpart === undefined || counterpart.length !== series.length) return null;
    worst = { ...worst, compared: worst.compared + 1 };
    series.forEach((value, k) => {
      const difference = Math.abs(value - (counterpart[k] ?? Number.NaN));
      if (!(difference <= worst.value)) worst = { ...worst, value: difference, joint, timeS: a.times[k] ?? 0 };
    });
  }
  return worst.compared === 0 ? null : worst;
}

/** DRV_ENGINE_CROSSCHECK: the reference run's joint series against the base run's, or why the comparison did not run. */
export function crossCheckItems(base: RunData, reference: RunData | string): ReviewItem[] {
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
  const worst = worstDifference(base, reference);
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
      values: { worstDifference: worst.value, atTimeS: worst.timeS, jointsCompared: worst.compared },
      threshold,
      note: `${base.engine} against ${reference.engine} over ${base.samples} samples`,
    }),
  ];
}
