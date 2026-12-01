/**
 * Plant 12 S3P, VC-S3P-44: the parity claims graded `full` in docs/plant/12-smart3d-parity/validation/data/parity_matrix.json are run, not
 * asserted. Plan SC-S3P-11 uses built commands only (the pack 02 SC-RTE-01 scene) through `build_project`, the path of `llull run plan.json`.
 * Each expected row names the matrix row it proves (`claim`); rows marked `finding` pin a gap found by running the plan (F-01, F-02): when
 * the behaviour changes the row fails and the matrix row must be re-graded.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';

const PACK = path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation');

interface Expected {
  step: number;
  path: string;
  value?: unknown;
  contains?: string;
  abs?: number;
  claim: string;
  finding?: string;
}
interface Plan {
  id: string;
  validates: string[];
  harness: { inline: Record<string, string> };
  actions: Array<Record<string, unknown>>;
  expected: Expected[];
}
interface Report {
  ok: boolean;
  steps: Array<{ ok: boolean; command: string; summary: string; data?: unknown }>;
}

/** `a.b[2].c` or `a[*].c` (map over the array). */
function pick(root: unknown, expression: string): unknown {
  const [head, ...rest] = expression.split('[*].');
  const walk = (node: unknown, dotted: string): unknown =>
    dotted
      .split(/\.|\[(\d+)\]/)
      .filter((key) => key !== undefined && key !== '')
      .reduce<unknown>((value, key) => (value === null || value === undefined ? undefined : (value as Record<string, unknown>)[key]), node);
  const base = walk(root, head as string);
  return rest.length === 0 ? base : (base as unknown[]).map((item) => walk(item, rest.join('[*].')));
}

/** Inline `harness.inline` fixtures: key `actions[i].params.<name>` = JSON file path relative to the plans folder. */
function load(file: string): Plan {
  const plan = JSON.parse(readFileSync(path.join(PACK, 'plans', file), 'utf8')) as Plan;
  for (const [target, relative] of Object.entries(plan.harness.inline)) {
    const match = /^actions\[(\d+)\]\.params\.(\w+)$/.exec(target);
    if (match === null) throw new Error(`bad inline target ${target}`);
    const action = plan.actions[Number(match[1])] as { params: Record<string, unknown> };
    action.params[match[2] as string] = JSON.parse(readFileSync(path.resolve(PACK, 'plans', relative), 'utf8')) as unknown;
  }
  return plan;
}

const matrix = JSON.parse(readFileSync(path.join(PACK, 'data/parity_matrix.json'), 'utf8')) as {
  rows: Array<{ id: string; llull: string }>;
};
const plan = load('sc-s3p-11-parity-claims-built.json');
const report = execute(createEmptyDocument(), 'build_project', { actions: plan.actions, onError: 'continue' }).data as Report;

describe('SC-S3P-11 parity claims on built commands (VC-S3P-44)', () => {
  it('runs every step', () => {
    expect(report.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`)).toEqual([]);
    expect(report.steps).toHaveLength(plan.actions.length);
  });

  it.each(plan.expected.map((row) => [`${row.finding ?? row.claim} step ${row.step} ${row.path}`, row] as const))('%s', (_label, row) => {
    const step = report.steps[row.step];
    const actual = row.path === 'summary' ? step?.summary : pick(step?.data, row.path.replace(/^data\./, ''));
    if (row.contains !== undefined) expect(actual).toContain(row.contains);
    else if (row.abs !== undefined && Array.isArray(row.value)) {
      expect(actual).toHaveLength(row.value.length);
      (row.value as number[]).forEach((value, index) =>
        expect(Math.abs(((actual as number[])[index] as number) - value)).toBeLessThanOrEqual(row.abs as number),
      );
    } else expect(actual).toEqual(row.value);
  });

  it('only proves rows that the matrix grades full, and pins findings on rows it grades partial', () => {
    const grade = new Map(matrix.rows.map((row) => [row.id, row.llull]));
    const wrong = plan.expected.filter((row) => grade.get(row.claim) !== (row.finding === undefined ? 'full' : 'partial'));
    expect(wrong.map((row) => `${row.claim} (${row.finding ?? 'claim'}) is ${grade.get(row.claim) ?? 'missing'}`)).toEqual([]);
    expect(plan.validates).toEqual(['VC-S3P-44']);
  });
});
