/** `remove_provision` (FR-SVC-15): delete provisions, e.g. the orphan and stale ones `check_penetrations` reports. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { getPenetrations, withPenetrations } from '../model';

/**
 * @affects systems.penetrations.provisions (removed; a grating opening and a member web hole go with it); a cut slab / wall opening stays in the host (delete_slab_opening / delete_building_element remove it)
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown provision -> PEN_PROVISION_UNKNOWN (nothing removed)
 */
export const removeProvision = defineCommand({
  name: 'remove_provision',
  annotations: { destructive: true },
  description:
    'Remove provisions (request_provision) by id: the fix of SVC_PROVISION_ORPHAN (the service no longer crosses the host) and SVC_PROVISION_STALE (a built or cut provision whose frozen void no longer holds the moved service). ' +
    'A cut slab opening or wall opening stays in the host (delete_slab_opening / delete_building_element remove it); a grating opening and a member web hole are removed WITH the provision (the host mesh and clash boxes are restored); after removal a crossing without a provision is SVC_UNOPENED_CROSSING again unless a real opening holds it. Nothing is removed unless every id exists. Mm documents only.',
  params: z.object({ provisionIds: z.array(z.string()).min(1).max(10000).describe('Provision ids (find_penetrations data.provisions).') }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'remove_provision', code, message, ids, ['provisionIds']);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getPenetrations(doc);
    const unknown = params.provisionIds.filter((id) => own(slice.provisions, id) === undefined);
    if (unknown.length > 0) return fail('PEN_PROVISION_UNKNOWN', `no provision ${unknown.join(', ')}`, unknown);
    const doomed = new Set(params.provisionIds);
    return {
      document: withPenetrations(doc, {
        ...slice,
        provisions: Object.fromEntries(Object.entries(slice.provisions).filter(([id]) => !doomed.has(id))),
        order: slice.order.filter((id) => !doomed.has(id)),
      }),
      summary: `Removed ${doomed.size} provision(s) (${[...doomed].join(', ')}).`,
      affected: [...doomed],
    };
  },
});
