/** `find_penetrations` (FR-SVC-14, TR-SVC-07): read-only crossings of pipe runs, HVAC ducts and electrical trays / conduits with slabs, walls, gratings and steel members. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refusePenetrations } from '../codes';
import { findCrossings, type Crossing } from '../crossings';
import { HOST_KINDS, getPenetrations, provisionsOf } from '../model';
import { crossingRow, provisionRow } from './rows';

const STATUSES = ['unopened', 'provided', 'opened'] as const;

/**
 * @affects none; data = { crossings, provisions, orphans, counts: { total, byStatus, byCode, byHost } }
 * @invariant crossing = a service centreline inside a host (BVH broad phase over the clash infrastructure), insulation-aware (outer size = OD + 2 x insulation); status unopened (SVC_UNOPENED_CROSSING) / provided (a non-rejected provision is linked) / opened (the host already has an opening that holds it); counts.byCode has no key for a code with no finding
 * @failure non-mm document -> PEN_UNITS_UNSUPPORTED
 */
export const findPenetrations = defineCommand({
  name: 'find_penetrations',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Read-only penetration finder: every crossing of a service body (spec-driven pipe runs, HVAC duct runs, electrical tray / conduit runs, legacy pipe / tray elements; insulation included) with a host (building slabs, walls, gratings, steel members). ' +
    'Each crossing is data.crossings[] { key, sourceId, sourceKind pipe|duct|tray|conduit, hostId, hostKind slab|wall|grating|member, hostMark, point [x, y, z], axis, thicknessMm (service length inside the host), shape round|rect, bareSizeMm, outerSizeMm (with insulation), insulationMm, status, provisionId, code? }. ' +
    'status "unopened" (code SVC_UNOPENED_CROSSING, an error) = no opening and no provision; "provided" = a provision (request_provision, not rejected) is linked; "opened" = the host already has an opening (slab opening, wall door / window) that holds the service. ' +
    'data.counts { total, byStatus, byCode, byHost }, data.provisions (existing, with status and size), data.orphans (provisions whose service no longer crosses their host). Filters: sourceIds, hostIds, hostKinds, statuses. Mm documents only. Next: request_provision, check_penetrations.',
  params: z.object({
    sourceIds: z.array(z.string()).describe('Only crossings of these service run ids.').optional(),
    hostIds: z.array(z.string()).describe('Only crossings with these host element ids.').optional(),
    hostKinds: z.array(z.enum(HOST_KINDS)).describe('Only these host kinds.').optional(),
    statuses: z.array(z.enum(STATUSES)).describe('Only crossings in these states.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    if (doc.units !== 'mm')
      return refusePenetrations(doc, 'find_penetrations', 'PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const found = findCrossings(doc, ctx?.spatialIndex);
    const wanted = found.crossings.filter(
      (crossing: Crossing) =>
        (params.sourceIds === undefined || params.sourceIds.includes(crossing.sourceId)) &&
        (params.hostIds === undefined || params.hostIds.includes(crossing.hostId)) &&
        (params.hostKinds === undefined || params.hostKinds.includes(crossing.hostKind)) &&
        (params.statuses === undefined || params.statuses.includes(crossing.status)),
    );
    const count = (pick: (crossing: Crossing) => string): Record<string, number> => {
      const counts: Record<string, number> = {};
      for (const crossing of wanted) counts[pick(crossing)] = (counts[pick(crossing)] ?? 0) + 1;
      return counts;
    };
    const unopened = wanted.filter((crossing) => crossing.status === 'unopened').length;
    const counts = {
      total: wanted.length,
      byStatus: count((crossing) => crossing.status),
      byCode: unopened === 0 ? {} : { SVC_UNOPENED_CROSSING: unopened },
      byHost: count((crossing) => crossing.hostKind),
    };
    return report(
      doc,
      wanted.length === 0
        ? 'Penetrations: no service crosses a host.'
        : `Penetrations: ${wanted.length} crossing(s), ${unopened} unopened (SVC_UNOPENED_CROSSING)${unopened > 0 ? ' - request_provision' : ''}; ${Object.entries(
            counts.byStatus,
          )
            .map(([status, n]) => `${n} ${status}`)
            .join(', ')}.`,
      {
        crossings: wanted.map(crossingRow),
        provisions: provisionsOf(getPenetrations(doc)).map(provisionRow),
        orphans: found.orphans.map((provision) => provision.id),
        counts,
      },
    );
  },
});
