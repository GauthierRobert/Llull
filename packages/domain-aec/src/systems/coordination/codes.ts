/** Refusal codes of the coordination commands (TECHNICAL_SPEC §8): code -> remediation. */

import { tableRejection } from '@core/commands/noop';

export const COORDINATION_REMEDIATION: Readonly<Record<string, string>> = {
  S3P_OBJECT_LOCKED:
    'Return the object to working with set_object_status (state "working", role "reviewer" when it is approved), edit it, then submit it again; objects that depend on it follow only while they are working.',
  S3P_STATUS_ROLE:
    'Approving an object, and leaving the approved state, is a reviewer decision: pass role "reviewer" (a human reviewer acts, not the agent alone).',
  S3P_STATUS_TRANSITION:
    'Follow the transition table: working -> in_review | approved; in_review -> working | rejected | approved; rejected -> working | in_review; approved -> working.',
  S3P_STATUS_REASON: 'Give a non-empty reason (what was reviewed or why the state changes).',
  S3P_OBJECT_UNKNOWN:
    'Pass an entity id, a building element id, a plant tag, or the id of a routed line, tie-in, inline component, containment run or duct run (find_entities, plant_data_table).',
  S3P_OBJECT_AMBIGUOUS: 'The tag names objects in several scopes: pass the id of the object instead.',
  S3P_DISCIPLINE_OWNED:
    'The object belongs to another discipline than the active one: run the command as its owner (set_active_discipline), hand it over with set_discipline_owner, or force the edit on purpose with set_active_discipline { discipline, forceReason }.',
  S3P_DISCIPLINE_INVALID:
    'Give a discipline (piping, hvac, electrical, structure, equipment, or none) and, to force edits across disciplines, a non-empty forceReason together with a discipline other than none.',
  INT_ACTION_UNKNOWN: 'Use the action names the dry run lists (data.actions[].action).',
};

export const refuseCoordination = tableRejection(COORDINATION_REMEDIATION);
