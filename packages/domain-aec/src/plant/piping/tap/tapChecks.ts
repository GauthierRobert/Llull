/** Checks of taps (FR-S3P-21): a tap whose host vanished (RTE_TAP_HOST_MISSING) or whose host surface is no longer where the tap stands (RTE_TAP_STALE). */

import type { CadDocument } from '@core/model/types';
import { len3, sub3 } from '@lib/vec3';
import { getPiping } from '../model';
import { isSurface, tapSurface } from './tapSurface';

export interface TapIssue {
  readonly code: 'RTE_TAP_HOST_MISSING' | 'RTE_TAP_STALE';
  readonly tieInId: string;
  readonly message: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

/** Surface drift beyond which a tap is stale, mm. */
export const TAP_DRIFT_MM = 0.5;

/** The issues of every tap, in tie-in order. */
export function tapIssues(doc: CadDocument): TapIssue[] {
  const piping = getPiping(doc);
  const found: TapIssue[] = [];
  for (const id of piping.tieInOrder) {
    const tieIn = piping.tieIns[id];
    if (tieIn?.tap === undefined) continue;
    const now = tapSurface(doc, tieIn.tap.host);
    if (!isSurface(now)) {
      found.push({
        code: 'RTE_TAP_HOST_MISSING',
        tieInId: id,
        message: `tap ${tieIn.tag} (${id}): its host no longer exists or cannot be resolved: ${now.message}`,
        detail: { host: tieIn.tap.host, reason: now.code },
      });
      continue;
    }
    const drift = len3(sub3(now.point, tieIn.tap.surface));
    if (drift > TAP_DRIFT_MM)
      found.push({
        code: 'RTE_TAP_STALE',
        tieInId: id,
        message: `tap ${tieIn.tag} (${id}) stands ${+drift.toFixed(3)} mm from where its host surface is now: re-create it with add_pipe_tap (delete the tie-in's runs first)`,
        detail: { driftMm: drift, stored: tieIn.tap.surface, now: now.point, host: tieIn.tap.host },
      });
  }
  return found;
}
