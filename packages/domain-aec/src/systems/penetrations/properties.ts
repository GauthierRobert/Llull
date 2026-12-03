/**
 * Entity properties of the penetrations plugin (FR-S3P-45, colour rules): a sleeve body is `category sleeve` with its provision facts; a host element's entities carry
 * `provisionStatus` (every non-rejected provision of the host: requested / approved / built) so a rule can colour the hosts that still wait for a decision.
 */

import type { PropertyBag, EntityPropertyProvider } from '@core/model/entityProperties';
import { buildingElementOf } from '../../building/evaluate/integrity';
import { own } from '../shared/own';
import { getPenetrations, provisionsOf } from './model';

/** @invariant pure; {} for an entity that is neither a sleeve body nor an entity of a provision host */
export const penetrationEntityProperties: EntityPropertyProvider = (doc, entityId): PropertyBag => {
  const slice = getPenetrations(doc);
  if (slice.order.length === 0) return {};
  const sleeve = entityId.endsWith('/sleeve') ? own(slice.provisions, entityId.slice(0, -'/sleeve'.length)) : undefined;
  if (sleeve !== undefined)
    return {
      category: 'sleeve',
      provisionStatus: sleeve.status,
      provisionType: sleeve.type,
      serviceKind: sleeve.serviceKind,
      host: sleeve.hostId,
    };
  const host = buildingElementOf(doc, entityId);
  if (host === null) return {};
  const statuses = provisionsOf(slice)
    .filter((provision) => provision.hostId === host && provision.status !== 'rejected')
    .map((provision) => provision.status);
  return statuses.length === 0 ? {} : { provisionStatus: statuses };
};
