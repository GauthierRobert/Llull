/** Stable refusal codes of the relationship query. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  REL_OBJECT_UNKNOWN:
    'Pass an id or tag of an object the model holds: equipment tag, "<tag>:<nozzle>", run / line / support / member / space ids (todo_list, equipment_ports, space_contents list them).',
  REL_OBJECT_AMBIGUOUS: 'Several objects carry that tag: pass the id instead.',
};

export const refuseRelationships = tableRejection(REMEDIATION);
