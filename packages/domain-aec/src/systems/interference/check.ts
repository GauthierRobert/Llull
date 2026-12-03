/** One interference run: the hits of the model ranked under the settings and reconciled with the stored records. */

import type { CadDocument } from '@core/model/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { aspectHits } from './aspectHits';
import { allOverlapHits } from './clashHits';
import { distanceHits } from './clearance';
import { spaceHits } from './spaceHits';
import { zoneHits } from './zones';
import { type InterferenceRecord, type InterferenceSlice, type SEVERITIES } from './model';
import { reconcileRecords, type Reconciled } from './reconcile';
import { type RankedHit, rankHits } from './severity';

export interface RunOutcome {
  readonly slice: InterferenceSlice;
  readonly reconciled: Reconciled;
  /** Records new, kept or resolved by this run, severity first. */
  readonly touched: readonly InterferenceRecord[];
  readonly bySeverity: Record<(typeof SEVERITIES)[number], number>;
  readonly step: number;
}

/** The ranked hits of the whole model under `slice`, only those with an object in `scope` when given. */
export function currentHits(
  doc: CadDocument,
  slice: InterferenceSlice,
  toleranceMm: number,
  scope?: ReadonlySet<string>,
  spatialIndex?: SpatialIndexPort | null,
): RankedHit[] {
  const hits = [
    ...allOverlapHits(doc, toleranceMm, spatialIndex),
    ...zoneHits(doc, toleranceMm, undefined, spatialIndex),
    ...aspectHits(doc, toleranceMm, undefined, spatialIndex, slice.aspects),
    ...spaceHits(doc, toleranceMm),
    ...distanceHits(doc, slice.clearanceMm, toleranceMm, scope, spatialIndex),
  ];
  const ranked = rankHits(hits, slice.aspects);
  return scope === undefined ? ranked : ranked.filter((hit) => scope.has(hit.pair[0]) || scope.has(hit.pair[1]));
}

/**
 * Runs the check: full transition table of `reconcileRecords`, the run ordinal advances by one.
 * @invariant deterministic; `scope` limits both the hits and the records that can resolve
 */
export function runCheck(
  doc: CadDocument,
  slice: InterferenceSlice,
  toleranceMm: number,
  scope?: ReadonlySet<string>,
  spatialIndex?: SpatialIndexPort | null,
): RunOutcome {
  const step = slice.lastRunStep === null ? 1 : slice.lastRunStep + 1;
  const hits = currentHits(doc, slice, toleranceMm, scope, spatialIndex);
  const reconciled = reconcileRecords(slice.records, hits, { mode: 'run', step, scope });
  const records = reconciled.records;
  const touched = reconciled.touched.map((id) => records[id] as InterferenceRecord);
  const bySeverity = { severe: 0, clearance: 0, optional: 0 };
  for (const record of touched) if (record.state !== 'resolved') bySeverity[record.severity]++;
  return { slice: { ...slice, records, lastRunStep: step }, reconciled, touched, bySeverity, step };
}
