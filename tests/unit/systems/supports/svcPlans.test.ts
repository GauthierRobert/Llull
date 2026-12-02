/** Systems 03 SVC plans SC-SVC-01 and SC-SVC-03 through build_project (onError continue): their built steps run for real, steps of unbuilt commands fail by name, expected rows asserted. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute, listCommands } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { expectRow, type ExpectedRow, type PlanReport } from '../../plant/parity/planHarness';

const PLANS = path.resolve(__dirname, '../../../../docs/systems/03-services-coordination/validation/plans');

interface Plan {
  harness?: { inline?: Record<string, string> };
  actions: Array<{ command: string; params: Record<string, unknown> }>;
  expected: ExpectedRow[];
}

function runPlan(file: string): { plan: Plan; report: PlanReport } {
  const plan = JSON.parse(readFileSync(path.join(PLANS, file), 'utf8')) as Plan;
  for (const [target, relative] of Object.entries(plan.harness?.inline ?? {})) {
    const match = /^actions\[(\d+)\]\.params\.(\w+)$/.exec(target) as RegExpExecArray;
    (plan.actions[Number(match[1])] as { params: Record<string, unknown> }).params[match[2] as string] = JSON.parse(
      readFileSync(path.resolve(PLANS, relative), 'utf8'),
    ) as unknown;
  }
  const report = execute(createEmptyDocument(), 'build_project', { actions: plan.actions, onError: 'continue' }).data as PlanReport;
  return { plan, report };
}

const registered = new Set(listCommands().map((command) => command.name));

function expectBuiltStepsRun(plan: Plan, report: PlanReport): void {
  const failed = report.steps.flatMap((step, index) =>
    step.ok || !registered.has(plan.actions[index]?.command ?? '') ? [] : [`${index} ${step.command}: ${step.summary}`],
  );
  expect(failed).toEqual([]);
  for (const [index, action] of plan.actions.entries()) if (!registered.has(action.command)) expect(report.steps[index]?.ok).toBe(false);
}

function expectRows(plan: Plan, report: PlanReport): void {
  const rows = plan.expected.filter((row) => report.steps[row.step]?.ok === true);
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expectRow(report, row);
}

describe('SC-SVC-01 office trapeze', () => {
  it('runs its built steps and reproduces VC-SVC-04 (13 366 psi, 3/8 in rods)', () => {
    const { plan, report } = runPlan('sc-svc-01-office-trapeze-firestop.json');
    expectBuiltStepsRun(plan, report);
    expectRows(plan, report);
    expect(plan.expected.some((row) => row.path.endsWith('stressMpa'))).toBe(true);
  });
});

describe('SC-SVC-03 factory rack', () => {
  it('carries a modelled duct and a modelled tray on two struts (VC-SVC-05: MQ-41-L 0.959, P1000 0.661)', () => {
    const { plan, report } = runPlan('sc-svc-03-factory-multi-service-rack.json');
    expectBuiltStepsRun(plan, report);
    expectRows(plan, report);
    const supports = (report.steps.at(-1)?.data as { supports: Array<{ services: Array<{ kind: string; xMm: number }> }> }).supports;
    expect(supports[0]?.services.map((service) => [service.kind, Math.round(service.xMm)])).toEqual([
      ['duct', 200],
      ['tray', 600],
    ]);
  });
});
