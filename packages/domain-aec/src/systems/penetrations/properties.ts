/**
 * Entity properties of the penetrations plugin (FR-S3P-45, colour rules): a sleeve body is `category sleeve` with its provision facts; a host element's entities carry
 * `provisionStatus` (every non-rejected provision of the host: requested / approved / built) so a rule can colour the hosts that still wait for a decision.
 */

import type { PropertyBag, EntityPropertyProvider } from '@core/model/entityProperties';
import { buildingElementOf } from '../../building/evaluate/integrity';
import { own } from '../shared/own';
import { getPenetrations, provisionsOf, type PenetrationsSlice } from './model';

const statusesByHost = new WeakMap<PenetrationsSlice, ReadonlyMap<string, readonly string[]>>();

/** The statuses of the non-rejected provisions of each host, built once per slice. */
function hostStatuses(slice: PenetrationsSlice): ReadonlyMap<string, readonly string[]> {
  const known = statusesByHost.get(slice);
  if (known !== undefined) return known;
  const index = new Map<string, string[]>();
  for (const provision of provisionsOf(slice))
    if (provision.status !== 'rejected') index.set(provision.hostId, [...(index.get(provision.hostId) ?? []), provision.status]);
  statusesByHost.set(slice, index);
  return index;
}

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
  const statuses = hostStatuses(slice).get(host);
  return statuses === undefined ? {} : { provisionStatus: statuses };
};
