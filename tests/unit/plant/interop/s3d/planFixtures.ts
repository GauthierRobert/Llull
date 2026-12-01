/** Plant 11 S3D: loads and runs the validation pack's scenario plans (`validation/plans/*.json`) through `build_project`, the path of `llull run plan.json`. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import { PACK } from './s3dFixtures';

export const PLANS = path.join(PACK, 'plans');

interface PlanAction {
  command: string;
  params: Record<string, unknown>;
  as?: string;
  note?: string;
}

export interface PlanRow {
  step: number;
  path: string;
  value?: unknown;
  abs?: number;
  contains?: string;
  containsCount?: Record<string, number>;
  relation?: string;
  equalsStep?: number;
}

export interface Plan {
  id: string;
  unbuilt?: string[];
  unbuiltParams?: string[];
  onError?: 'continue' | 'abort';
  harness?: { inline?: Record<string, string> };
  actions: PlanAction[];
  expected: PlanRow[];
}

export interface PlanStep {
  ok: boolean;
  command: string;
  summary: string;
  data?: unknown;
  error?: { code: string; ids: readonly string[]; paths: readonly string[]; remediation: string };
}

/** A fixture reference `file.json` or `file.json#a.b.c` of the plan's `harness.inline`, resolved against the plans folder. */
function inlined(reference: string): unknown {
  const [file = '', fragment] = reference.split('#');
  const text = readFileSync(path.join(PLANS, file), 'utf8');
  if (file.endsWith('.csv')) return text;
  const whole: unknown = JSON.parse(text);
  return fragment === undefined ? whole : fragment.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], whole);
}

/** The plan with its `harness.inline` fixtures put into the params they name (`actions[i].params.key`). */
export function loadPlan(file: string): Plan {
  const plan = JSON.parse(readFileSync(path.join(PLANS, file), 'utf8')) as Plan;
  for (const [target, reference] of Object.entries(plan.harness?.inline ?? {})) {
    const match = /^actions\[(\d+)\]\.params\.(\w+)$/.exec(target);
    const action = match === null ? undefined : plan.actions[Number(match[1])];
    if (match !== null && action !== undefined) action.params[match[2] as string] = inlined(reference);
  }
  return plan;
}

export interface PlanRun {
  steps: PlanStep[];
  aliases: Record<string, string[]>;
  /** The document after the plan (a refused step leaves it as it was). */
  document: CadDocument;
}

export const withKernel = (kernel: GeometryKernel | null): ExecutionContext => ({ ...defaultContext(), kernel });

const bind = (value: unknown, aliases: Record<string, string[]>): unknown => {
  if (typeof value === 'string') return value.startsWith('$') ? (aliases[value.slice(1)]?.[0] ?? value) : value;
  if (Array.isArray(value)) return value.map((item) => bind(item, aliases));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, bind(item, aliases)]));
  return value;
};

/**
 * Runs the actions of `plan` one by one through `execute` from an empty document (the plans have no loops: `build_project` gives the same documents).
 * A step record holds both the refusal (`error`) and the answer (`data`) of a command: `build_project` keeps only one of them per step, and the plans
 * of this pack state both on a refusal (`error.code` and `data.ruleIds`). `as` binds the affected ids; `$alias` in params is the first of them.
 */
export function runPlan(plan: Plan, options: { count?: number; ctx?: ExecutionContext } = {}): PlanRun {
  let doc = createEmptyDocument();
  const aliases: Record<string, string[]> = {};
  const steps: PlanStep[] = [];
  for (const action of plan.actions.slice(0, options.count ?? plan.actions.length)) {
    const result = execute(doc, action.command, bind(action.params, aliases), options.ctx ?? defaultContext());
    const ok = result.rejected !== true;
    if (ok) doc = result.document;
    if (action.as !== undefined) aliases[action.as] = result.affected;
    steps.push({
      ok,
      command: action.command,
      summary: result.summary,
      ...(result.data === undefined ? {} : { data: result.data }),
      ...(result.error === undefined ? {} : { error: result.error }),
    });
    if (!ok && plan.onError !== 'continue') break;
  }
  return { steps, aliases, document: doc };
}
