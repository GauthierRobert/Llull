/**
 * Plant 11 S3D: runs the five scenario plans of the validation pack (`validation/plans/sc-s3d-0*.json`) through `build_project` (the path of
 * `llull run plan.json`) and compares each `expected` row with the step's `data` / `error` (AF-23). `harness.inline` fixtures are inlined first; rows use
 * `value` (exact or with `abs`), `contains` / `containsCount`, `relation` (a stated closed form, evaluated for the forms the pack uses) or `equalsStep`.
 * SC-S3D-04 runs with a scripted XDE kernel (the geometry files) and again without a kernel (VC-S3D-13 no-kernel path).
 */

import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readCsv } from '@lib/csvRead';
import { sha256Hex } from '@lib/sha256';
import { fakeXdeKernel } from '../../../../helpers/fakeXdeKernel';
import { loadPlan, PLANS, runPlan, withKernel, type Plan, type PlanRow, type PlanStep } from './planFixtures';

const FORMS = /^([^.[\]]+)|\[([^\]]*)\]|\.([^.[\]]+)/g;

/** `a.b[0].c`, `list[code=X].ids` (a filter keeps the matching items, a property of a list maps over it), `[name^=prefix]`, `[*]`, `files[name=…].column.NPD`. */
function pick(root: unknown, expression: string): unknown {
  const tokens = [...expression.matchAll(FORMS)].map((match) => match[1] ?? match[3] ?? `[${match[2] ?? ''}]`);
  const walk = (node: unknown, rest: string[]): unknown => {
    const [head, ...tail] = rest;
    if (head === undefined) return node;
    if (head === '[*]') return Array.isArray(node) ? node.map((item) => walk(item, tail)) : undefined;
    const filter = /^\[(\w+)(\^?=)(.*)\]$/.exec(head);
    if (filter !== null && Array.isArray(node)) {
      const [, key = '', operator, wanted = ''] = filter;
      const kept = node.filter((item: Record<string, unknown>) =>
        operator === '=' ? String(item[key]) === wanted : String(item[key]).startsWith(wanted),
      );
      // `name` is unique in a package: a name filter names one file
      return walk(key === 'name' && operator === '=' ? kept[0] : kept, tail);
    }
    const index = /^\[(\d+)\]$/.exec(head);
    if (index !== null) return walk(Array.isArray(node) ? node[Number(index[1])] : undefined, tail);
    if (Array.isArray(node) && head !== 'length') return node.map((item) => walk(item, rest));
    if (head === 'column' && typeof node === 'object' && node !== null && 'content' in node)
      return columns(String((node as { content: unknown }).content), tail);
    return walk((node as Record<string, unknown> | undefined)?.[head], tail);
  };
  return walk(root, tokens);
}

/** `column.<Header>` of a CSV file record: the cells of that column. */
function columns(content: string, tail: string[]): unknown {
  const read = readCsv(content);
  if (!read.ok) return undefined;
  const at = (read.rows[0] ?? []).indexOf(tail[0] ?? '');
  return read.rows.slice(1).map((row) => row[at]);
}

function close(actual: unknown, wanted: unknown, abs: number, where: string): void {
  if (typeof wanted === 'number' && typeof actual === 'number')
    expect(Math.abs(actual - wanted), `${where}: ${actual} vs ${wanted}`).toBeLessThanOrEqual(abs);
  else if (Array.isArray(wanted) && Array.isArray(actual)) {
    expect(actual.length, where).toBe(wanted.length);
    wanted.forEach((value, index) => close(actual[index], value, abs, `${where}[${index}]`));
  } else expect(actual, where).toEqual(wanted);
}

const resolveAliases = (value: unknown, aliases: Record<string, string[]>): unknown => {
  if (typeof value === 'string' && value.startsWith('$')) return aliases[value.slice(1)]?.[0] ?? value;
  return Array.isArray(value) ? value.map((item) => resolveAliases(item, aliases)) : value;
};

const countOf = (text: string, part: string): number => text.split(part).length - 1;

/** The relations of the pack that have a closed form: `<= n`, and the manifest hashes against the files. */
function relation(row: PlanRow, step: PlanStep, actual: unknown): boolean {
  const limit = /^<= (\d+)$/.exec(row.relation ?? '');
  if (limit !== null) {
    expect(Number(actual), row.path).toBeLessThanOrEqual(Number(limit[1]));
    return true;
  }
  if (row.path === 'data.manifest.files[*].sha256') {
    const data = step.data as {
      files: Array<{ name: string; sha256: string; content?: string; base64?: string }>;
      manifest: { files: Array<{ name: string; sha256: string }> };
    };
    for (const entry of data.manifest.files) {
      const file = data.files.find((candidate) => candidate.name === entry.name);
      expect(file?.sha256, entry.name).toBe(entry.sha256);
      if (file?.content !== undefined) expect(sha256Hex(file.content), entry.name).toBe(entry.sha256);
    }
    return true;
  }
  return false;
}

function checkRow(row: PlanRow, steps: PlanStep[], aliases: Record<string, string[]>): boolean {
  const step = steps[row.step];
  if (step === undefined) return false;
  const root = { ...(step as unknown as Record<string, unknown>), ...((step.data ?? {}) as Record<string, unknown>) };
  const actual = pick(root, row.path);
  const wanted = resolveAliases(row.value, aliases);
  const flat = Array.isArray(actual) && actual.length === 1 && !Array.isArray(wanted) ? actual[0] : actual;
  if (row.contains !== undefined) expect(String(actual), row.path).toContain(row.contains);
  else if (row.containsCount !== undefined)
    for (const [part, count] of Object.entries(row.containsCount)) expect(countOf(String(actual), part), `${row.path} ${part}`).toBe(count);
  else if (row.equalsStep !== undefined)
    expect(actual, row.path).toEqual(
      pick({ ...(steps[row.equalsStep] as object), ...((steps[row.equalsStep]?.data ?? {}) as object) }, row.path),
    );
  else if (row.relation !== undefined) return relation(row, step, actual);
  else close(flat, wanted, row.abs ?? 0, `step ${row.step} ${row.path}`);
  return true;
}

const PLAN_FILES = readdirSync(PLANS)
  .filter((file) => file.endsWith('.json'))
  .sort();

describe('the scenario plans of the pack', () => {
  it('are the five plans SC-S3D-01 ... 05', () => {
    expect(PLAN_FILES.map((file) => loadPlan(file).id)).toEqual(['SC-S3D-01', 'SC-S3D-02', 'SC-S3D-03', 'SC-S3D-04', 'SC-S3D-05']);
  });

  describe.each(PLAN_FILES)('%s', (file) => {
    const plan: Plan = loadPlan(file);
    const run = runPlan(plan, { ctx: withKernel(fakeXdeKernel().kernel) });

    it('runs every step of the plan to its expected outcome', () => {
      expect(run.steps).toHaveLength(plan.actions.length);
      const unchecked: string[] = [];
      for (const row of plan.expected) if (!checkRow(row, run.steps, run.aliases)) unchecked.push(`${row.step} ${row.path}`);
      // rows that state a relation without a closed form here (bbox of the rotated corners) are covered by their own tests
      expect(unchecked).toEqual(plan.id === 'SC-S3D-01' ? ['10 data.s3d.bboxPlantM.min'] : []);
    });

    it('is deterministic: a second run gives byte-identical step data', () => {
      const again = runPlan(plan, { ctx: withKernel(fakeXdeKernel().kernel) });
      const stable = (steps: PlanStep[]): string => JSON.stringify(steps.map((step) => [step.ok, step.data, step.error]));
      expect(again.steps.length).toBe(run.steps.length);
      expect(stable(again.steps)).toBe(stable(run.steps));
    });
  });
});
