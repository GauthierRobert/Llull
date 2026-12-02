/** `set_provision_status` (FR-SVC-15): requested / approved / rejected / built. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { PROVISION_STATUSES, getPenetrations, withPenetrations, type Provision, type ProvisionStatus } from '../model';

const ALLOWED: Readonly<Record<ProvisionStatus, readonly ProvisionStatus[]>> = {
  requested: ['approved', 'rejected'],
  approved: ['built', 'rejected', 'requested'],
  rejected: ['requested'],
  built: [],
};

/**
 * @affects systems.penetrations.provisions[ids].status (and note)
 * @invariant transitions: requested -> approved | rejected; approved -> built | rejected | requested; rejected -> requested; built is final; all-or-nothing
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown provision -> PEN_PROVISION_UNKNOWN; disallowed transition (also to the same status) -> PEN_STATUS_TRANSITION (nothing applied)
 */
export const setProvisionStatus = defineCommand({
  name: 'set_provision_status',
  description:
    'Move provisions (request_provision) through their workflow: "requested" -> "approved" | "rejected"; "approved" -> "built" | "rejected" | "requested"; "rejected" -> "requested"; "built" is final. ' +
    'Approved provisions are the ones create_openings_from_provisions cuts; a rejected provision no longer covers its crossing (SVC_UNOPENED_CROSSING again). Nothing is applied unless every id accepts the transition. Optional note is stored on each provision.',
  params: z.object({
    provisionIds: z.array(z.string()).min(1).max(10000).describe('Provision ids (request_provision / find_penetrations data.provisions).'),
    status: z.enum(PROVISION_STATUSES).describe('New status.'),
    note: z.string().max(500).describe('Reason / remark stored on the provisions.').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'set_provision_status', code, message, ids, ['provisionIds']);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getPenetrations(doc);
    const unknown = params.provisionIds.filter((id) => own(slice.provisions, id) === undefined);
    if (unknown.length > 0) return fail('PEN_PROVISION_UNKNOWN', `no provision ${unknown.join(', ')}`, unknown);
    const ids = [...new Set(params.provisionIds)];
    const current = (id: string): Provision => own(slice.provisions, id) as Provision;
    const blocked = ids.filter((id) => !ALLOWED[current(id).status].includes(params.status));
    if (blocked.length > 0)
      return fail(
        'PEN_STATUS_TRANSITION',
        `${blocked.map((id) => `${id} is ${current(id).status}`).join(', ')}: cannot go to ${params.status}`,
        blocked,
      );
    const provisions = { ...slice.provisions };
    for (const id of ids)
      provisions[id] = { ...current(id), status: params.status, ...(params.note === undefined ? {} : { note: params.note }) };
    return {
      document: withPenetrations(doc, { ...slice, provisions }),
      summary: `Set ${ids.length} provision(s) to ${params.status} (${ids.join(', ')}).`,
      affected: ids,
    };
  },
});
