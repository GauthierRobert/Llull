/** Re-derivation of provisions after a command (TR-SVC-07, TR-S3P-07): a provision follows its crossing when the service or the host moved / resized (point, axis, size, sleeve length refreshed); orphans keep their last snapshot. */

import type { CadDocument } from '@core/model/types';
import { findCrossings, matchProvisions } from './crossings';
import { getPenetrations, provisionsOf, withPenetrations } from './model';
import { provisionSnapshot, sameSnapshot } from './sizing';

const UNCHANGED = { notes: [], affected: [] } as const;

/** Whether anything a crossing depends on changed by reference: building elements, pipe runs, duct runs, containment runs. */
function crossingInputsChanged(previous: CadDocument, next: CadDocument): boolean {
  return (
    previous.building?.elements !== next.building?.elements ||
    previous.plant?.piping !== next.plant?.piping ||
    previous.systems?.hvac !== next.systems?.hvac ||
    previous.systems?.electrical !== next.systems?.electrical
  );
}

/**
 * @invariant returns `next` itself, no notes, when there are no provisions or none of the crossing inputs changed (reference checks only); otherwise one crossing scan
 */
export function reconcileProvisions(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.systems?.penetrations;
  if (slice === undefined || slice.order.length === 0 || !crossingInputsChanged(previous, next)) return { document: next, ...UNCHANGED };
  const found = findCrossings(next);
  const provisions = provisionsOf(slice);
  const matched = matchProvisions(found.crossings, provisions);
  const moved: string[] = [];
  const updated = { ...slice.provisions };
  for (const [key, provision] of matched) {
    const crossing = found.crossings.find((candidate) => candidate.key === key);
    if (crossing === undefined) continue;
    const refreshed = { ...provision, ...provisionSnapshot(crossing, provision.clearanceMm) };
    if (sameSnapshot(provision, refreshed)) continue;
    updated[provision.id] = refreshed;
    moved.push(provision.id);
  }
  if (moved.length === 0) return { document: next, ...UNCHANGED };
  return {
    document: withPenetrations(next, { ...getPenetrations(next), provisions: updated }),
    notes: [`Re-derived ${moved.length} provision(s) with their crossing (${moved.join(', ')}).`],
    affected: moved,
  };
}
