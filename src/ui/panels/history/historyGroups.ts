// The history as a list of actions: the steps of one plan (one click in the app, one plan of an agent) are one row. Pure.

import type { FeatureStep } from '@core/model/types';
import type { StepOrigin } from '@core/model/stepOrigin';
import { stepText, type StepTextDoc } from './stepText';

interface IndexedStep {
  readonly step: FeatureStep;
  /** 0-based place in the whole history. */
  readonly index: number;
}

export interface HistoryGroup {
  /** Id of its first step. */
  readonly id: string;
  readonly steps: readonly IndexedStep[];
  readonly origin: StepOrigin | null;
}

/** Neighbouring steps of one plan. A step moved away from its plan stands alone. */
export function groupSteps(history: readonly FeatureStep[]): HistoryGroup[] {
  const groups: { id: string; steps: IndexedStep[]; origin: StepOrigin | null }[] = [];
  history.forEach((step, index) => {
    const last = groups.at(-1);
    const plan = step.origin?.plan;
    if (last !== undefined && plan !== undefined && last.origin?.plan === plan && last.origin.at === step.origin?.at) {
      last.steps.push({ step, index });
      return;
    }
    groups.push({ id: step.id, steps: [{ step, index }], origin: step.origin ?? null });
  });
  return groups;
}

/** Steps that prepare another one: never what a plan was about. */
const PREPARES = /^(set_|define_|create_layer|assign_|fit_view)/;

/** What the plan was for: its own title, else its last telling step. */
export function groupTitle(doc: StepTextDoc, { origin, steps }: HistoryGroup): string {
  if (origin?.title !== undefined) return origin.title;
  const telling = [...steps].reverse().find(({ step }) => !PREPARES.test(step.name)) ?? steps.at(-1);
  return telling === undefined ? '' : `${stepText(doc, telling.step).title} and ${steps.length - 1} more`;
}

export const SOURCE_NAME: Readonly<Record<StepOrigin['source'], string>> = { app: 'You', cli: 'Agent' };
export const SOURCE_HINT: Readonly<Record<StepOrigin['source'], string>> = {
  app: 'Made in this app',
  cli: 'Made through the llull command line (an AI agent or a script)',
};

/** "14:05" today, else the day too. */
export function originTime(at: string, now: Date = new Date()): string {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return '';
  const today = time.toDateString() === now.toDateString();
  return time.toLocaleString(undefined, today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
}
