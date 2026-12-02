/** Shared scene of the support suites: the SC-S3P-03 pump-to-drum line under three IPE300 beams, catalogue and rod-hanger template (plan steps 0..12). */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { getSupports, type PlacedSupport } from '@aec/systems/supports/model';
import { loadScenarioPlan } from '../../plant/parity/planHarness';

/** Plan steps 0..`last` (default: up to the template), with `edit` applied to the actions first. */
export function supportScene(
  last = 12,
  edit: (actions: Array<{ command: string; params?: Record<string, unknown> }>) => void = () => undefined,
): CadDocument {
  const plan = loadScenarioPlan('sc-s3p-03-support-assemblies.json');
  const actions = plan.actions.slice(0, last + 1);
  edit(actions);
  const result = execute(createEmptyDocument(), 'build_project', { actions, onError: 'abort' });
  if (result.rejected === true) throw new Error(result.summary);
  return result.document;
}

export const placed = (doc: CadDocument): PlacedSupport[] => {
  const supports = getSupports(doc);
  return supports.supportOrder.map((id) => supports.supports[id] as PlacedSupport);
};

export const HANGERS = { line: '100-P-1001-CS150', assemblyId: 'RH-1', spacing: 4000 };
