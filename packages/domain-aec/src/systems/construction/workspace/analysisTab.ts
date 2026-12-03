/** The `analysis` tab: the pipe stress models with their load cases and the pipes / runs they cover. */

import type { CadDocument } from '@core/model/types';
import { own } from '../../shared/own';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

export function analysisTab(doc: CadDocument, budget: Budget): WorkspaceNode[] {
  const stress = doc.plant?.stress;
  if (stress === undefined) return [];
  return nodesOf(budget, stress.modelOrder, (modelId) => {
    const model = own(stress.models, modelId);
    if (model === undefined) return null;
    return budget.node(model.id, 'stress_model', model.name, () => [
      ...nodesOf(budget, model.loadCases, (loadCase) =>
        budget.node(`${model.id}/${loadCase.name}`, 'load_case', `${loadCase.name} (${loadCase.type})`),
      ),
      ...nodesOf(budget, model.scope.ids, (id) => budget.node(id, model.scope.kind === 'runs' ? 'pipe_run' : 'pipe', id)),
    ]);
  });
}
