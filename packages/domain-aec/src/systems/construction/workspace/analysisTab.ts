/** The `analysis` tab: the pipe stress models with their load cases and the pipes / runs they cover. */

import type { CadDocument } from '@core/model/types';
import { own } from '../../shared/own';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

export function analysisTab(doc: CadDocument, budget: Budget): WorkspaceNode[] {
  const stress = doc.plant?.stress;
  if (stress === undefined) return [];
  return nodesOf(stress.modelOrder, (modelId) => {
    const model = own(stress.models, modelId);
    if (model === undefined) return null;
    const cases = nodesOf(model.loadCases, (loadCase) =>
      budget.node(`${model.id}/${loadCase.name}`, 'load_case', `${loadCase.name} (${loadCase.type})`),
    );
    const scope = nodesOf(model.scope.ids, (id) => budget.node(id, model.scope.kind === 'runs' ? 'pipe_run' : 'pipe', id));
    return budget.node(model.id, 'stress_model', model.name, [...cases, ...scope]);
  });
}
