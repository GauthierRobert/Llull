/**
 * Local detect (FR-S3P-34): the plugin's `reconcile`, run by the host after every mutating command. When the slice has `localCheck` on, the
 * building elements the command changed (reference diff) are checked against their neighbours and the new hits are stored as `new` records.
 * @invariant returns `next` itself, no notes, when localCheck is off or no building element or pipe run changed (O(1) / one reference scan); deterministic
 */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../building/model';
import { aspectHits } from './aspectHits';
import { DEFAULT_TOLERANCE_MM, localOverlapHits } from './clashHits';
import { distanceHits } from './clearance';
import { spaceHits } from './spaceHits';
import { zoneHits } from './zones';
import { labelPair } from './labels';
import { getInterference, withInterference } from './store';
import { reconcileRecords } from './reconcile';
import { rankHits } from './severity';

const UNCHANGED = { notes: [], affected: [] } as const;

/**
 * Ids of the objects `next` changed against `previous` by reference: building elements, and spec-driven pipe runs (`plant.piping.runs`).
 * Other body sources (electrical, plant access parts that are not building elements) are only seen by the next full run.
 */
function changedObjectIds(previous: CadDocument, next: CadDocument): Set<string> {
  const changed = new Set<string>();
  const [before, after] = [getBuilding(previous).elements, getBuilding(next).elements];
  if (before !== after) for (const [id, element] of Object.entries(after)) if (before[id] !== element) changed.add(id);
  const [runsBefore, runsAfter] = [previous.plant?.piping?.runs, next.plant?.piping?.runs];
  if (runsAfter !== undefined && runsBefore !== runsAfter)
    for (const [id, run] of Object.entries(runsAfter)) if (runsBefore?.[id] !== run) changed.add(id);
  return changed;
}

export function reconcileLocalInterference(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.systems?.interference;
  if (slice === undefined || !slice.localCheck) return { document: next, ...UNCHANGED };
  const changed = changedObjectIds(previous, next);
  if (changed.size === 0) return { document: next, ...UNCHANGED };
  const hits = [
    ...localOverlapHits(next, changed, DEFAULT_TOLERANCE_MM),
    ...zoneHits(next, DEFAULT_TOLERANCE_MM, changed),
    ...aspectHits(next, DEFAULT_TOLERANCE_MM, changed, undefined, slice.aspects),
    ...spaceHits(next, DEFAULT_TOLERANCE_MM, changed),
    ...distanceHits(next, slice.clearanceMm, DEFAULT_TOLERANCE_MM, changed),
  ];
  const ranked = rankHits(hits, getInterference(next).aspects);
  const step = slice.lastRunStep === null ? 0 : slice.lastRunStep;
  const reconciled = reconcileRecords(slice.records, ranked, { mode: 'local', step });
  if (reconciled.counts.new === 0) return { document: next, ...UNCHANGED };
  const created = reconciled.touched.map((id) => reconciled.records[id]);
  const label = created.flatMap((record) => (record === undefined ? [] : [`${labelPair(next, record)} ${record.severity}`]));
  return {
    document: withInterference(next, { ...slice, records: reconciled.records }),
    notes: [`local interference check: ${reconciled.counts.new} new (${label.slice(0, 5).join('; ')}${label.length > 5 ? '; …' : ''}).`],
    affected: [],
  };
}
