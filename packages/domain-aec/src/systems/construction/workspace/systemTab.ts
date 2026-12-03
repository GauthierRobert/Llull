/** The `system` tab: pipe lines with their runs, HVAC systems with their duct runs, containment runs with the cables routed through them. */

import { getPiping } from '../../../plant/piping/model';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '../../electrical/model';
import { getHvac, systemRuns } from '../../hvac/model';
import { own } from '../../shared/own';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

export function systemTab(doc: CadDocument, budget: Budget): WorkspaceNode[] {
  const piping = getPiping(doc);
  const hvac = getHvac(doc);
  const electrical = getElectrical(doc);
  const lines = nodesOf(budget, piping.lineOrder, (lineId) => {
    const line = own(piping.lines, lineId);
    if (line === undefined) return null;
    return budget.node(line.id, 'pipe_line', line.lineNumber, () =>
      nodesOf(
        budget,
        piping.runOrder.filter((runId) => own(piping.runs, runId)?.lineId === lineId),
        (runId) => budget.node(runId, 'pipe_run', runId),
      ),
    );
  });
  const systems = nodesOf(budget, hvac.systemOrder, (systemId) => {
    const system = own(hvac.systems, systemId);
    if (system === undefined) return null;
    return budget.node(system.id, 'hvac_system', system.name, () =>
      nodesOf(budget, systemRuns(hvac, systemId), (run) => budget.node(run.id, 'duct_run', `${run.shape} ${run.id}`)),
    );
  });
  const containment = nodesOf(budget, electrical.runOrder, (runId) => {
    const run = own(electrical.runs, runId);
    if (run === undefined) return null;
    return budget.node(run.id, 'containment_run', `${run.type} ${run.id}`, () =>
      nodesOf(
        budget,
        electrical.cableOrder.filter((cableId) => own(electrical.paths, cableId)?.runIds.includes(runId) === true),
        (cableId) => budget.node(cableId, 'cable', own(electrical.cables, cableId)?.tag ?? cableId),
      ),
    );
  });
  return [...lines, ...systems, ...containment];
}
