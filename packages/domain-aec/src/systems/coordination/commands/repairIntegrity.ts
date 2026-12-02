import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { refuseCoordination } from '../codes';
import { integrityFindings, REPAIR_KINDS, type RepairAction } from '../integrity/findings';
import { objectLockGuard } from '../lockGuard';
import { applyAction, describeAction } from '../integrity/repair';
import { findingRow, tallyByCode } from './checkIntegrity';

const NAME = 'repair_integrity';
const MAX_PASSES = 4;

const keyOf = (action: RepairAction): string => JSON.stringify(action);

/**
 * @affects doc.plant (run end references, plant objects), doc.building (hosted elements, support members), doc.systems.coordination.status - only with apply: true
 * @invariant a repair removes a dangling record or re-links it by tag (same tag, same provider, exactly one candidate); it never invents data; the dry run changes nothing
 * @invariant repairs repeat (at most 4 passes) because removing a plant object can leave a link to it dangling; findings without an action are listed, never touched
 * @failure an action name outside the list -> INT_ACTION_UNKNOWN, document unchanged
 */
export const repairIntegrity = defineCommand({
  name: NAME,
  description:
    'Repair what check_integrity reports, only by removing dangling records or re-linking by tag. Dry run by default: apply false lists data.actions [{ action, code, objectIds, description }] and changes nothing. ' +
    'Actions: clear_run_end_ref (a run end keeps its point and becomes an open end), relink_plant_object (the tag matches exactly one unclaimed model object of the same kind), remove_plant_object (its model object is gone and no re-link exists), ' +
    'clear_line_link, clear_support_member (the pipe support is left unattached), remove_building_element (a hosted element whose host is gone, through delete_building_element), remove_status (a status of a deleted object), remove_owner (the discipline owner of a deleted object). ' +
    'INT_DUPLICATE_TAG and a run of a missing line have no repair: they are listed in data.unrepaired (renumber_tags / delete_pipe_run decide). actions limits the repair to those action names. ' +
    'Returns data = { applied, actions, unrepaired, remaining { total, byCode }, failed }; remaining is checked after the repair. Refusal: INT_ACTION_UNKNOWN.',
  params: z.object({
    apply: z.boolean().optional().describe('true: make the repairs. Default false: dry run, lists them and changes nothing.'),
    actions: z
      .array(z.string())
      .optional()
      .describe(`Only these action names (${REPAIR_KINDS.join(', ')}). Omit for every repairable finding.`),
  }),
  run: (doc, params, ctx): CommandResult => {
    const unknown = (params.actions ?? []).filter((name) => !(REPAIR_KINDS as readonly string[]).includes(name));
    if (unknown.length > 0)
      return refuseCoordination(doc, NAME, 'INT_ACTION_UNKNOWN', `unknown action(s) ${unknown.join(', ')}`, [], ['actions']);
    const wanted = (action: RepairAction): boolean => params.actions === undefined || params.actions.includes(action.kind);
    const before = integrityFindings(doc);
    const planned = before.flatMap((finding) =>
      finding.action !== undefined && wanted(finding.action) ? [{ finding, action: finding.action }] : [],
    );
    const unrepaired = before.filter((finding) => finding.action === undefined).map(findingRow);
    const actions = planned.map(({ finding, action }) => ({
      action: action.kind,
      code: finding.code,
      objectIds: finding.objectIds,
      description: describeAction(action),
    }));
    if (params.apply !== true)
      return report(
        doc,
        `repair_integrity: dry run, ${actions.length} action(s) planned, ${unrepaired.length} finding(s) without a repair; apply: true makes them.`,
        { applied: false, actions, unrepaired, remaining: { total: before.length, byCode: tallyByCode(before) }, failed: [] },
      );
    let current: CadDocument = doc;
    const done: typeof actions = [];
    const failed: Array<{ description: string; reason: string }> = [];
    const refused = new Set<string>();
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const todo = integrityFindings(current).flatMap((finding) =>
        finding.action !== undefined && wanted(finding.action) && !refused.has(keyOf(finding.action))
          ? [{ finding, action: finding.action }]
          : [],
      );
      if (todo.length === 0) break;
      for (const { finding, action } of todo) {
        const result = applyAction(current, action, ctx);
        const lock = typeof result === 'string' ? null : objectLockGuard.check(current, result, NAME);
        if (lock !== null && typeof lock !== 'string') {
          refused.add(keyOf(action));
          const states = Object.values(lock.error.detail?.['states'] ?? {}).join(', ');
          failed.push({ description: describeAction(action), reason: `locked (${states})` });
        } else if (typeof result === 'string' || result === current) {
          refused.add(keyOf(action));
          failed.push({ description: describeAction(action), reason: typeof result === 'string' ? result : 'the action changed nothing' });
        } else {
          current = result;
          done.push({ action: action.kind, code: finding.code, objectIds: finding.objectIds, description: describeAction(action) });
        }
      }
    }
    const after = integrityFindings(current);
    const affected = [...new Set(done.flatMap((entry) => entry.objectIds))];
    return {
      document: current,
      summary: `repair_integrity: ${done.length} action(s) applied${failed.length === 0 ? '' : `, ${failed.length} failed`}; ${after.length} finding(s) remain${after.length === 0 ? '' : ` (${Object.keys(tallyByCode(after)).join(', ')})`}.`,
      affected,
      data: { applied: true, actions: done, unrepaired, remaining: { total: after.length, byCode: tallyByCode(after) }, failed },
    };
  },
});
