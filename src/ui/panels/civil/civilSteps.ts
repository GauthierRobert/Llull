// Start state of the civil workflow sections: a step is done once it holds objects; done steps and the first step not done start expanded.

import type { CivilCategory, CivilModel } from '@aec/index';
import type { WorkflowStepView } from '@ui/panels/PanelParts';
import type { CivilStepState } from './CivilParts';

const STEP_CATEGORIES = {
  survey: ['pointGroup'],
  terrain: ['surface'],
  earthworks: ['platform'],
  roads: ['alignment'],
  drainage: ['manhole', 'pipe'],
} as const satisfies Record<string, readonly CivilCategory[]>;

export type CivilStep = keyof typeof STEP_CATEGORIES;

export function civilStepStates(civil: CivilModel | undefined): Record<CivilStep, CivilStepState> {
  const present = new Set(Object.values(civil?.objects ?? {}).map((object) => object.category));
  const steps = Object.keys(STEP_CATEGORIES) as CivilStep[];
  const isDone = (step: CivilStep): boolean => STEP_CATEGORIES[step].some((category) => present.has(category));
  const next = steps.find((step) => !isDone(step));
  return Object.fromEntries(steps.map((step) => [step, { done: isDone(step), defaultOpen: isDone(step) || step === next }])) as Record<
    CivilStep,
    CivilStepState
  >;
}

const STEP_LABEL: Readonly<Record<CivilStep, string>> = {
  survey: 'Survey',
  terrain: 'Terrain',
  earthworks: 'Earthworks',
  roads: 'Roads',
  drainage: 'Drainage',
};

/** The civil workflow at a glance: one cell per step with its object count, and the first step not done (null when all are). */
export function civilWorkflow(civil: CivilModel | undefined): { steps: WorkflowStepView[]; next: CivilStep | null } {
  const objects = Object.values(civil?.objects ?? {});
  const states = civilStepStates(civil);
  const ids = Object.keys(STEP_CATEGORIES) as CivilStep[];
  const steps = ids.map((id): WorkflowStepView => {
    const categories: readonly CivilCategory[] = STEP_CATEGORIES[id];
    const count = objects.filter((object) => categories.includes(object.category)).length;
    return {
      id,
      label: STEP_LABEL[id],
      status: states[id].done ? 'done' : 'todo',
      detail: count === 0 ? 'to do' : `${count} ${count === 1 ? 'object' : 'objects'}`,
    };
  });
  return { steps, next: ids.find((id) => !states[id].done) ?? null };
}
