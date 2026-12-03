import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { refuseCoordination } from '../codes';
import { getCoordination, OBJECT_STATES, statusOf, STATUS_ROLES, withCoordination, type ObjectState } from '../model';
import { resolveObject } from '../resolve';
import { judgeTransition } from '../transitions';

const NAME = 'set_object_status';

/**
 * @affects doc.systems.coordination.status (one record per object: state, reason, role, step)
 * @invariant all-or-nothing: every object is resolved and every transition judged before any status changes; an object not in the slice is working
 * @invariant only working objects are edited: any other state makes the lock guard refuse every command that changes or removes the object (S3P_OBJECT_LOCKED)
 * @failure unknown / ambiguous object -> S3P_OBJECT_UNKNOWN / S3P_OBJECT_AMBIGUOUS; blank reason -> S3P_STATUS_REASON; approving or leaving approved without role reviewer -> S3P_STATUS_ROLE; transition not in the table or unchanged state -> S3P_STATUS_TRANSITION; document unchanged
 */
export const setObjectStatus = defineCommand({
  name: NAME,
  description:
    'Set the approval status of model objects: working (editable), in_review, rejected, approved. Every state except working LOCKS the object: any command that changes or removes it ' +
    '(its entity, building element, plant data record, routed line / run, tie-in, containment run, duct run with its inline components and terminals, also a spec edit that re-derives a run; cables routed through a locked tray are separate objects and stay free) is refused with S3P_OBJECT_LOCKED and the document unchanged; consequences on other unlocked objects are still made ' +
    '(moving a pump re-routes its unlocked run). Transitions: working -> in_review | approved; in_review -> working | rejected | approved; rejected -> working | in_review; approved -> working. ' +
    'Setting approved and leaving approved need role "reviewer" (S3P_STATUS_ROLE for a designer); a reason is required (S3P_STATUS_REASON). ' +
    'objectIds accepts entity ids, building element ids, plant tags (V-101) and plant object ids, routed line / tie-in / inline component ids, containment run ids (crun-*) and duct run ids (duct-*); all are checked before any is set (S3P_OBJECT_UNKNOWN). ' +
    'Illegal or unchanged transitions are S3P_STATUS_TRANSITION. Returns data = { statuses [{ objectId, from, to, role }] }; affected = the canonical object ids.',
  params: z.object({
    objectIds: z
      .array(z.string())
      .min(1)
      .max(1000)
      .describe(
        'Objects to set: entity ids, building element ids, plant tags or plant object ids, routed line / tie-in / inline component ids, containment run ids (route_containment, convert_cable_tray) or duct run ids (route_duct).',
      ),
    state: z
      .enum(OBJECT_STATES)
      .describe('New state: working (editable), in_review, rejected, approved. Everything but working locks the object.'),
    reason: z.string().describe('Why the state is set (what was reviewed or why it is reopened); a blank reason is refused.'),
    role: z.enum(STATUS_ROLES).describe('Role the caller acts as: designer or reviewer. Approving and leaving approved need reviewer.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const reason = params.reason.trim();
    if (reason === '') return refuseCoordination(doc, NAME, 'S3P_STATUS_REASON', 'a non-empty reason is required', [], ['reason']);
    const ids: string[] = [];
    for (const reference of params.objectIds) {
      const resolved = resolveObject(doc, reference);
      if (!resolved.ok) return refuseCoordination(doc, NAME, resolved.code, resolved.message, [reference], ['objectIds']);
      if (!ids.includes(resolved.id)) ids.push(resolved.id);
    }
    const slice = getCoordination(doc);
    const changes: Array<{ objectId: string; from: ObjectState; to: ObjectState; role: string }> = [];
    for (const id of ids) {
      const from = statusOf(slice, id)?.state ?? 'working';
      const verdict = judgeTransition(from, params.state, params.role);
      if (verdict === 'role')
        return refuseCoordination(
          doc,
          NAME,
          'S3P_STATUS_ROLE',
          `${id}: ${from} -> ${params.state} needs role reviewer, got ${params.role}`,
          [id],
          ['role'],
        );
      if (verdict === 'illegal')
        return refuseCoordination(
          doc,
          NAME,
          'S3P_STATUS_TRANSITION',
          `${id}: ${from} -> ${params.state} is not a legal transition`,
          [id],
          ['state'],
        );
      changes.push({ objectId: id, from, to: params.state, role: params.role });
    }
    const step = recordedStep(doc, ctx?.stepKey);
    const status = {
      ...slice.status,
      ...Object.fromEntries(
        ids.map((id) => {
          const was = statusOf(slice, id);
          const reopened = was?.state === 'working';
          return [id, { state: params.state, reason, byRole: params.role, step, ...(reopened ? { reopened: true as const } : {}) }];
        }),
      ),
    };
    return {
      document: withCoordination(doc, { ...slice, status }),
      summary: `${NAME}: ${ids.length} object(s) ${params.state} as ${params.role} (${ids.join(', ')}): ${reason}.`,
      affected: ids,
      data: { statuses: changes },
    };
  },
});

/** The number of the history step running the command (its key survives replay, L8), else the step it is about to become. */
function recordedStep(doc: CadDocument, stepKey: string | undefined): number {
  const keyed = stepKey === undefined ? Number.NaN : Number(stepKey);
  if (Number.isSafeInteger(keyed) && keyed >= 1) return keyed;
  return typeof doc.nextStepNumber === 'number' ? doc.nextStepNumber : 1;
}
