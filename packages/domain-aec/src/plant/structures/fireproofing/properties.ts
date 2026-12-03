/**
 * Entity properties of the fireproofing plugin (FR-S3P-45, colour rules): the entities of a protected host (steel member, vessel with a skirt / legs) carry `fireproofing` (`<type>-<condition>`,
 * e.g. `box-add`), `fireproofingThicknessMm` and, when given, `fireproofingRating`, so a colour rule can paint protected steel.
 */

import type { PropertyBag, EntityPropertyProvider } from '@core/model/entityProperties';
import { buildingElementOf } from '../../../building/evaluate/integrity';
import { getFireproofing, type FireproofingRecord, type FireproofingSlice } from './model';

const byHost = new WeakMap<FireproofingSlice, ReadonlyMap<string, FireproofingRecord>>();

/** The record of each host (the first one when a document holds two: a duplicate host is refused on load). */
function hostIndex(slice: FireproofingSlice): ReadonlyMap<string, FireproofingRecord> {
  const known = byHost.get(slice);
  if (known !== undefined) return known;
  const index = new Map<string, FireproofingRecord>();
  for (const id of slice.order) {
    const record = slice.records[id];
    if (record !== undefined && !index.has(record.hostId)) index.set(record.hostId, record);
  }
  byHost.set(slice, index);
  return index;
}

/** @invariant pure; {} for an entity whose host element has no fireproofing record */
export const fireproofingEntityProperties: EntityPropertyProvider = (doc, entityId): PropertyBag => {
  const slice = getFireproofing(doc);
  if (slice.order.length === 0) return {};
  const host = buildingElementOf(doc, entityId);
  if (host === null) return {};
  const record = hostIndex(slice).get(host);
  if (record === undefined) return {};
  return {
    fireproofing: `${record.type}-${record.condition}`,
    fireproofingThicknessMm: record.thicknessMm,
    ...(record.rating === undefined ? {} : { fireproofingRating: record.rating }),
  };
};
