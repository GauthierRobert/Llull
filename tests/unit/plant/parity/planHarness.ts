/**
 * Shared runner of the gap 12 S3P scenario plans (`docs/plant/12-smart3d-parity/validation/plans/*.json`): loads a plan with its
 * `harness.inline` fixtures, runs it through `build_project` (the path of `llull run plan.json`) and reads expected rows by path.
 * Paths: `data.a.b[2].c`, `data.rows[*].tag` (map), `data.cables[tag=C-101].routedLengthMm` (first array item whose field equals the value).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';

const S3P_PACK = path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation');

export interface ExpectedRow {
  step: number;
  path: string;
  value?: unknown;
  contains?: string;
  abs?: number;
  relation?: string;
  claim?: string;
  finding?: string;
}
export interface ScenarioPlan {
  id: string;
  validates: string[];
  harness?: { inline?: Record<string, string> };
  actions: Array<{ command: string; params?: Record<string, unknown>; [key: string]: unknown }>;
  expected: ExpectedRow[];
}
interface StepReport {
  ok: boolean;
  command: string;
  summary: string;
  data?: unknown;
  error?: { code: string; [key: string]: unknown };
}
export interface PlanReport {
  ok: boolean;
  steps: StepReport[];
}

/** Plan `file` (relative to the plans folder) with its inline fixtures (`actions[i].params.<name>` = JSON file relative to the plans folder). */
export function loadScenarioPlan(file: string): ScenarioPlan {
  const plan = JSON.parse(readFileSync(path.join(S3P_PACK, 'plans', file), 'utf8')) as ScenarioPlan;
  for (const [target, relative] of Object.entries(plan.harness?.inline ?? {})) {
    const match = /^actions\[(\d+)\]\.params\.(\w+)$/.exec(target);
    if (match === null) throw new Error(`bad inline target ${target}`);
    const action = plan.actions[Number(match[1])] as { params: Record<string, unknown> };
    action.params[match[2] as string] = JSON.parse(readFileSync(path.resolve(S3P_PACK, 'plans', relative), 'utf8')) as unknown;
  }
  return plan;
}

/** Runs the plan's actions through `build_project` with `onError: continue` and returns the step reports. */
export function runScenarioPlan(plan: ScenarioPlan): PlanReport {
  return execute(createEmptyDocument(), 'build_project', { actions: plan.actions, onError: 'continue' }).data as PlanReport;
}

const SEGMENT = /([^.[\]]+)|\[(\d+)\]|\[(\w+)=([^\]]+)\]/g;

function walk(node: unknown, dotted: string): unknown {
  let value = node;
  for (const match of dotted.matchAll(SEGMENT)) {
    if (value === null || value === undefined) return undefined;
    const [, key, index, field, equals] = match;
    if (key !== undefined) value = (value as Record<string, unknown>)[key];
    else if (index !== undefined) value = (value as unknown[])[Number(index)];
    else
      value = Array.isArray(value)
        ? value.find((item) => String((item as Record<string, unknown>)[field as string]) === equals)
        : undefined;
  }
  return value;
}

/** Value at `expression` in `root` (see the module comment for the path syntax). */
function pick(root: unknown, expression: string): unknown {
  const [head, ...rest] = expression.split('[*].');
  const base = walk(root, head as string);
  return rest.length === 0 ? base : (base as unknown[]).map((item) => walk(item, rest.join('[*].')));
}

/** The value an expected row reads: `summary`, `error.code`, or a `data.` path of the step. */
export function actualOf(report: PlanReport, row: ExpectedRow): unknown {
  const step = report.steps[row.step];
  if (row.path === 'summary') return step?.summary;
  if (row.path.startsWith('error.')) return pick(step?.error, row.path.slice('error.'.length));
  return pick(step?.data, row.path.replace(/^data\./, ''));
}

/** Asserts a `value` / `contains` / `abs` row (a `relation` row is asserted by the suite itself; `"absent"` means undefined). */
export function expectRow(report: PlanReport, row: ExpectedRow): void {
  const actual = actualOf(report, row);
  if (row.contains !== undefined) expect(actual).toContain(row.contains);
  else if (row.value === 'absent') expect(actual).toBeUndefined();
  else if (row.abs !== undefined && Array.isArray(row.value)) {
    expect(actual).toHaveLength(row.value.length);
    (row.value as number[]).forEach((value, index) =>
      expect(Math.abs(((actual as number[])[index] as number) - value)).toBeLessThanOrEqual(row.abs as number),
    );
  } else if (row.abs !== undefined) expect(Math.abs((actual as number) - (row.value as number))).toBeLessThanOrEqual(row.abs);
  else expect(actual).toEqual(row.value);
}
