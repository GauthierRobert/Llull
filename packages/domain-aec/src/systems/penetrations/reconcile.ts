/**
 * Re-derivation of provisions after a command (TR-SVC-07, TR-S3P-07): a provision whose service or host no longer exists is dropped; a realized provision whose cut opening is gone
 * loses `realized`; an unfrozen provision follows its crossing (point, axis, size, sleeve length refreshed); a FROZEN one (built, or cut into a host) keeps its snapshot, so a moved
 * service leaves it stale (check_penetrations: SVC_PROVISION_STALE) instead of dragging the void along.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { getBuilding } from '../../building/model';
import { gratingHolesOf, memberHolesOf } from '../../steel/hostOpenings';
import { findCrossings, matchProvisions } from './crossings';
import { serviceOrElementExists } from './exists';
import { getPenetrations, isFrozen, provisionsOf, withPenetrations, type Provision } from './model';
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

const sameOutline = (a: readonly Vec2[], b: readonly Vec2[]): boolean =>
  a.length === b.length &&
  a.every((point, index) => Math.abs(point[0] - (b[index] as Vec2)[0]) < 1e-6 && Math.abs(point[1] - (b[index] as Vec2)[1]) < 1e-6);

/** Whether the opening a provision was cut as still exists in its host. */
function realizationHolds(doc: CadDocument, provision: Provision): boolean {
  const { realized } = provision;
  if (realized === undefined || realized.kind === 'record') return true;
  if (realized.kind === 'member_opening')
    return (
      realized.hole !== undefined &&
      memberHolesOf(doc, realized.hostId).some((hole) => JSON.stringify(hole) === JSON.stringify(realized.hole))
    );
  if (realized.kind === 'grating_opening')
    return (
      realized.outline !== undefined &&
      gratingHolesOf(doc, realized.hostId).some((hole) => sameOutline(hole, realized.outline as readonly Vec2[]))
    );
  const elements = getBuilding(doc).elements;
  if (realized.kind === 'wall_opening') return realized.elementId !== undefined && Object.hasOwn(elements, realized.elementId);
  const slab = elements[realized.hostId];
  return slab?.category === 'slab' && (slab.openings ?? []).some((opening) => sameOutline(opening, realized.outline ?? []));
}

/**
 * @invariant returns `next` itself, no notes, when there are no provisions or none of the crossing inputs changed (reference checks only); a second reconcile is a no-op
 */
export function reconcileProvisions(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.systems?.penetrations;
  if (slice === undefined || slice.order.length === 0 || !crossingInputsChanged(previous, next)) return { document: next, ...UNCHANGED };
  const dropped: string[] = [];
  const released: string[] = [];
  let provisions: Provision[] = [];
  for (const provision of provisionsOf(slice)) {
    if (!serviceOrElementExists(next, provision.sourceId) || !serviceOrElementExists(next, provision.hostId)) {
      dropped.push(provision.id);
      continue;
    }
    if (provision.realized !== undefined && !realizationHolds(next, provision)) {
      const { realized, ...rest } = provision;
      void realized;
      released.push(provision.id);
      provisions.push(rest);
      continue;
    }
    provisions.push(provision);
  }
  const found = findCrossings(
    withPenetrations(next, {
      ...slice,
      provisions: Object.fromEntries(provisions.map((p) => [p.id, p])),
      order: provisions.map((p) => p.id),
    }),
  );
  const matched = matchProvisions(found.crossings, provisions);
  const moved: string[] = [];
  const refreshed = new Map<string, Provision>();
  for (const [key, provision] of matched) {
    if (isFrozen(provision)) continue;
    const crossing = found.crossings.find((candidate) => candidate.key === key);
    if (crossing === undefined) continue;
    const updated = { ...provision, ...provisionSnapshot(crossing, provision.clearanceMm) };
    if (sameSnapshot(provision, updated)) continue;
    refreshed.set(provision.id, updated);
    moved.push(provision.id);
  }
  if (dropped.length === 0 && released.length === 0 && moved.length === 0) return { document: next, ...UNCHANGED };
  provisions = provisions.map((provision) => refreshed.get(provision.id) ?? provision);
  const notes = [
    ...(moved.length > 0 ? [`Re-derived ${moved.length} provision(s) with their crossing (${moved.join(', ')}).`] : []),
    ...(released.length > 0 ? [`Provision(s) ${released.join(', ')} lost their cut opening (it no longer exists in the host).`] : []),
    ...(dropped.length > 0 ? [`Dropped ${dropped.length} provision(s) of a deleted service or host (${dropped.join(', ')}).`] : []),
  ];
  return {
    document: withPenetrations(next, {
      ...getPenetrations(next),
      provisions: Object.fromEntries(provisions.map((p) => [p.id, p])),
      order: provisions.map((p) => p.id),
    }),
    notes,
    affected: [...moved, ...released, ...dropped],
  };
}
