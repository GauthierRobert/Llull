/**
 * Golden pins of the PHY-09 validation plans (docs/physics/09-structural-dynamics/validation/plans): the id-normalized document and the
 * answers of the pure quick checks at 9 significant digits; replaying a plan on a fresh document gives the identical document and data.
 * The beamdy8 SSD plan is only set up here (its solve needs CalculiX: integration gate).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { normalize } from './normalize';

interface Step {
  command: string;
  ok: boolean;
  summary: string;
  data?: unknown;
}

const PLANS = 'docs/physics/09-structural-dynamics/validation/plans';

function run(name: string): { steps: Step[]; document: ReturnType<typeof createEmptyDocument> } {
  const actions = JSON.parse(readFileSync(`${PLANS}/${name}.plan.json`, 'utf8')) as unknown[];
  const result = execute(createEmptyDocument(), 'build_project', { actions });
  const data = result.data as { steps: Step[] };
  return { steps: data.steps, document: result.document };
}

const failures = (steps: Step[]): string[] => steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`);

describe('09 DYN validation plans, golden', () => {
  it('dyn_quick_checks: every step succeeds, the answers are pinned and replay is identical', () => {
    const plan = run('dyn_quick_checks');
    expect(failures(plan.steps)).toEqual([]);
    expect(normalize(plan.document)).toMatchSnapshot('document');
    expect(plan.steps.map((step) => [step.command, step.data])).toMatchSnapshot('answers');
    const again = run('dyn_quick_checks');
    expect(again.document).toEqual(plan.document);
    expect(again.steps.map((step) => step.data)).toEqual(plan.steps.map((step) => step.data));
  });

  it.each(['dyn_cantilever_random_gevs', 'dyn_beamdy8_ssd'])('%s: the set-up builds, is pinned and replays identically', (name) => {
    const plan = run(name);
    expect(failures(plan.steps)).toEqual([]);
    expect(normalize(plan.document)).toMatchSnapshot('document');
    expect(run(name).document).toEqual(plan.document);
  });
});
