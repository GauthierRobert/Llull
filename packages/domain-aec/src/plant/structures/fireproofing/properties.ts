/**
 * Entity properties of the fireproofing plugin (FR-S3P-45, colour rules): the entities of a protected host (steel member, vessel with a skirt / legs) carry `fireproofing` (`<type>-<condition>`,
 * e.g. `box-add`), `fireproofingThicknessMm` and, when given, `fireproofingRating`, so a colour rule can paint protected steel.
 */

import type { PropertyBag, EntityPropertyProvider } from '@core/model/entityProperties';
import { buildingElementOf } from '../../../building/evaluate/integrity';
import { getFireproofing } from './model';

/** @invariant pure; {} for an entity whose host element has no fireproofing record */
export const fireproofingEntityProperties: EntityPropertyProvider = (doc, entityId): PropertyBag => {
  const slice = getFireproofing(doc);
  if (slice.order.length === 0) return {};
  const host = buildingElementOf(doc, entityId);
  if (host === null) return {};
  const record = slice.order.map((id) => slice.records[id]).find((candidate) => candidate?.hostId === host);
  if (record === undefined) return {};
  return {
    fireproofing: `${record.type}-${record.condition}`,
    fireproofingThicknessMm: record.thicknessMm,
    ...(record.rating === undefined ? {} : { fireproofingRating: record.rating }),
  };
};
