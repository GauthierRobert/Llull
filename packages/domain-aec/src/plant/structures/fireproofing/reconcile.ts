/** Re-derivation of fireproofing after a command (TR-S3P-07): a record whose host member / vessel was deleted is dropped; quantities need no reconcile (derived on read). */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { getFireproofing, withFireproofing } from './model';

/** @invariant returns `next` itself with no notes when the building elements are the same object as before or no record lost its host (one reference check) */
export function reconcileFireproofing(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.plant?.fireproofing;
  if (slice === undefined || slice.order.length === 0 || getBuilding(previous).elements === getBuilding(next).elements)
    return { document: next, notes: [], affected: [] };
  const elements = getBuilding(next).elements;
  const orphans = slice.order.filter((id) => !Object.hasOwn(elements, slice.records[id]?.hostId ?? ''));
  if (orphans.length === 0) return { document: next, notes: [], affected: [] };
  const gone = new Set(orphans);
  const document = withFireproofing(next, {
    ...getFireproofing(next),
    records: Object.fromEntries(Object.entries(slice.records).filter(([id]) => !gone.has(id))),
    order: slice.order.filter((id) => !gone.has(id)),
  });
  return {
    document,
    notes: [`Dropped ${orphans.length} fireproofing record(s) of deleted hosts (${orphans.join(', ')}).`],
    affected: orphans,
  };
}
