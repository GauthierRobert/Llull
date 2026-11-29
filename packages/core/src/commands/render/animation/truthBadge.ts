/** The truth badge of render_animation (FR-MOV-21, TR-MOV-19): one check_motion_truth run (level quick) through the registry, its verdict as a corner label. */

import { isRecord } from '../../../lib/isRecord';
import type { CadDocument } from '../../../model/types';
import type { ExecutionContext } from '../../types';
import type { Rgb } from './rasterOverlay';
import type { TruthBadge } from './overlays';

export type TruthVerdict = 'trusted' | 'plausible' | 'not_trusted' | 'not_run';

/** `data.truth` of render_animation. */
export interface TruthOutcome {
  readonly verdict: TruthVerdict;
  readonly level: 'quick';
  readonly durationS: number;
  /** Item counts by status of the check, absent when it did not run. */
  readonly counts?: Readonly<Record<string, number>>;
  /** The check's own summary line, or why it did not run. */
  readonly summary: string;
}

const VERDICTS: readonly TruthVerdict[] = ['trusted', 'plausible', 'not_trusted'];

/** Runs check_motion_truth (level quick) once on `doc` over `durationS`; a check that cannot run (no command, no engine, a refusal) is `not_run` with the reason. */
export function truthOf(
  doc: CadDocument,
  durationS: number,
  timestep: number | undefined,
  ctx: ExecutionContext | undefined,
): TruthOutcome {
  const check = ctx?.registry('check_motion_truth');
  if (check === undefined)
    return {
      verdict: 'not_run',
      level: 'quick',
      durationS,
      summary: 'check_motion_truth is not registered (the dynamics plugin is not installed)',
    };
  const result = check.run(doc, { level: 'quick', duration: durationS, ...(timestep === undefined ? {} : { timestep }) }, ctx);
  const data = result.data;
  const verdict = isRecord(data) ? VERDICTS.find((name) => name === data['verdict']) : undefined;
  if (verdict === undefined || !isRecord(data)) return { verdict: 'not_run', level: 'quick', durationS, summary: result.summary };
  const counts: Record<string, number> = {};
  const items = Array.isArray(data['items']) ? data['items'] : [];
  for (const item of items) {
    const status = isRecord(item) && typeof item['status'] === 'string' ? item['status'] : null;
    if (status !== null) counts[status] = (counts[status] ?? 0) + 1;
  }
  return { verdict, level: 'quick', durationS, counts, summary: result.summary };
}

const BADGES: Record<TruthVerdict, { text: string; color: Rgb }> = {
  trusted: { text: 'truth: trusted', color: [120, 230, 130] },
  plausible: { text: 'truth: plausible', color: [255, 200, 70] },
  not_trusted: { text: 'truth: NOT TRUSTED', color: [255, 100, 100] },
  not_run: { text: 'truth: not run', color: [180, 180, 196] },
};

export const badgeOf = (truth: TruthOutcome): TruthBadge => BADGES[truth.verdict];
