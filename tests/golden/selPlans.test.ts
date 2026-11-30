/**
 * Golden pin of the 12 MSEL plan substitute_block_ti (docs/physics/12-material-selection/validation/plans/substitute_block_ti_proposed.json):
 * the 08 7075 block, mass_properties (140.5 g, VC-SEL-10) and substitute_material to Ti-6Al-4V with the same geometry (221.439 g). The
 * normalized document and the substitution data are pinned; margins answer SEL_NO_ANALYSIS (no 05 analysis in the plan); replay is identical.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { expectedCase } from '../unit/selection/fixtures';
import { normalize, normalizeGeometry } from './normalize';

interface Step {
  command: string;
  ok: boolean;
  summary: string;
  data?: unknown;
}

const PLAN = 'docs/physics/12-material-selection/validation/plans/substitute_block_ti_proposed.json';

function run(): { steps: Step[]; document: ReturnType<typeof createEmptyDocument> } {
  const actions = JSON.parse(readFileSync(PLAN, 'utf8')) as unknown[];
  const result = execute(createEmptyDocument(), 'build_project', { actions });
  const data = result.data as { steps: Step[] };
  expect(data.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`)).toEqual([]);
  return { steps: data.steps, document: result.document };
}

interface Substitution {
  mass: { beforeG: number; afterG: number };
  unverified: boolean;
  reviewRequired: boolean;
  findings?: { code: string }[];
}

describe('12 MSEL substitute_block_ti plan, golden', () => {
  it('swaps 7075-T6 for Ti-6Al-4V on the 08 block (140.5 g to 221.439 g, unverified); replay is identical', () => {
    const plan = run();
    expect(normalize(plan.document)).toMatchSnapshot('document');
    const [mass] = plan.steps.filter((step) => step.command === 'mass_properties').map((step) => step.data) as { massG?: number }[];
    const rel = (got: number, id: string): number => Math.abs(got / (expectedCase(id).value as number) - 1);
    expect(rel(mass?.massG ?? Number.NaN, 'VC-SEL-10')).toBeLessThan(1e-9);
    const swap = plan.steps.find((step) => step.command === 'substitute_material')?.data as Substitution;
    expect(rel(swap.mass.beforeG, 'VC-SEL-10')).toBeLessThan(1e-9);
    expect(rel(swap.mass.afterG, 'VC-SEL-11')).toBeLessThan(1e-9);
    expect(swap.unverified).toBe(true);
    expect(swap.reviewRequired).toBe(true);
    expect(swap).toMatchSnapshot('substitute_material');
    const again = run();
    expect(again.document).toEqual(plan.document);
    expect(JSON.stringify(again.steps)).toBe(JSON.stringify(plan.steps));
    const replayed = execute(plan.document, 'replay_history', {});
    expect(normalizeGeometry(replayed.document)).toEqual(normalizeGeometry(plan.document));
  });
});
