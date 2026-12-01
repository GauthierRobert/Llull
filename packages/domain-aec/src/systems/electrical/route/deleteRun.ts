/** `delete_containment_run`: removes a run (and the tiers stacked on it) with its bodies; cable paths through it are flagged broken by the reconcile. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../codes';
import { getElectrical, withElectrical } from '../model';
import { withoutRunEntities } from './derive';

/**
 * @affects removes systems.electrical.runs[runId] and runs with tierOf = runId, with their bodies
 * @failure unknown run -> ELC_ROUTE_INVALID
 */
export const deleteContainmentRun = defineCommand({
  name: 'delete_containment_run',
  description:
    'Delete a containment run with its tiers and derived bodies. Cables routed through it keep their stored path but are flagged ELC_ROUTE_BROKEN by check_electrical until route_cables is run again.',
  annotations: { destructive: true },
  params: z.object({ runId: z.string().describe('Run id (affected[0] of route_containment).') }),
  run: (doc, { runId }): CommandResult => {
    const electrical = getElectrical(doc);
    if (electrical.runs[runId] === undefined)
      return refuse(doc, 'delete_containment_run', 'ELC_ROUTE_INVALID', `no run ${runId}`, [runId], ['runId']);
    const ids = electrical.runOrder.filter((id) => id === runId || electrical.runs[id]?.tierOf === runId);
    let next = doc;
    for (const id of ids) next = withoutRunEntities(next, id);
    const after = getElectrical(next);
    const converted = Object.fromEntries(Object.entries(after.converted).filter(([, runs]) => !runs.some((id) => ids.includes(id))));
    return {
      document: withElectrical(next, { ...after, converted }),
      summary: `Deleted containment run(s) ${ids.join(', ')}.`,
      affected: ids,
    };
  },
});
