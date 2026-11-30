/** R4 `each` (list splice) and `check … of=alias[i]` (indexed check target). */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { CheckResult } from '@design/checks';
import { buildValueExpr } from '@design/valueExpr';
import { evaluateValue, type EvalHost, type Value } from '@design/valueEval';
import { RunBudget } from '@design/budget';
import { DesignError } from '@design/errors';

const apply = (source: string): CommandResult => execute(createEmptyDocument(), 'apply_design', { source });
const checksOf = (source: string): CheckResult[] => (apply(source).data as { checks: CheckResult[] }).checks;

const host = (budget?: RunBudget): EvalHost => ({
  line: 7,
  vars: {},
  parameters: { n: 3 },
  functions: new Map(),
  alias: () => undefined,
  ...(budget === undefined ? {} : { budget }),
});
const ctx = { units: 'mm', paramKey: null, line: 7 } as const;
const run = (text: string, budget?: RunBudget): Value => evaluateValue(buildValueExpr(text, ctx), host(budget));
const failure = (text: string, budget?: RunBudget): DesignError => {
  try {
    run(text, budget);
  } catch (error) {
    if (error instanceof DesignError) return error;
    throw error;
  }
  throw new Error(`"${text}" did not fail`);
};

beforeAll(async () => {
  setGeometryKernel(await createManifoldKernel());
});
afterAll(() => setGeometryKernel(null));

describe('each', () => {
  it('splices a list into a literal and flattens a comprehension body', () => {
    expect(run('[0, each [1, 2], 3]')).toEqual([0, 1, 2, 3]);
    expect(run('[for i in 0..<3: each [i, i * 10]]')).toEqual([0, 0, 1, 10, 2, 20]);
    expect(run('[for i in 0..<2: each [for j in 0..<2: i * 2 + j]]')).toEqual([0, 1, 2, 3]);
    expect(run('[for i in 0..<3: each if i == 1 then [] else [i]]')).toEqual([0, 2]);
    expect(run('[each 0..<n, each []]')).toEqual([0, 1, 2]);
  });

  it('is deterministic', () => {
    const text = '[for i in 0..<5: each [i, i * i]]';
    expect(run(text)).toEqual(run(text));
  });

  it('refuses a non-list operand and a misplaced each, naming the line', () => {
    expect(failure('[each 3]')).toMatchObject({ code: 'DESIGN_EXPR_TYPE', line: 7 });
    expect(failure('each [1]')).toMatchObject({ code: 'DESIGN_SYNTAX', line: 7 });
    expect(failure('[1, each]')).toMatchObject({ code: 'DESIGN_SYNTAX' });
    expect(failure('(each [1])')).toMatchObject({ code: 'DESIGN_SYNTAX' });
  });

  it('is bounded: huge splices hit the list limit, many hit the run budget, deep nesting is a syntax error', () => {
    expect(failure('[each 0..<90000, each 0..<90000]')).toMatchObject({ code: 'DESIGN_LIST_LIMIT' });
    expect(failure('[for i in 0..<400: each [for j in 0..<400: j]]')).toMatchObject({ code: 'DESIGN_LIST_LIMIT' });
    const budget = new RunBudget();
    let thrown: DesignError | null = null;
    for (let k = 0; k < 200 && thrown === null; k++) {
      try {
        run('[each 0..<50000, each 0..<40000]', budget);
      } catch (error) {
        thrown = error instanceof DesignError ? error : null;
      }
    }
    expect(thrown).toMatchObject({ code: 'DESIGN_EVAL_LIMIT', line: 7 });
    expect(failure(`${'[each '.repeat(150)}1${']'.repeat(150)}`)).toMatchObject({ code: 'DESIGN_SYNTAX' });
  });
});

const BOXES = 'add_box a size=[1,1,1]\nadd_box b size=[1,1,1] position=[3,0,0]\nadd_box c size=[1,1,1] position=[6,0,0]\n';
const GROUP = `${BOXES}duplicate_entities g ids=[a, b, c]\n`;

describe('each in a design', () => {
  const source = `${GROUP}move_entities m ids=[each g[0..<2], g[2]] delta=[0,0,100]\n`;

  it('splices an alias group into a command list param and regenerates with identical ids', () => {
    const first = apply(source);
    expect(first.error).toBeUndefined();
    expect(Object.values(first.document.entities).filter((e) => e.position[2] > 50)).toHaveLength(3);
    expect(apply(source).document).toEqual(first.document);
  });

  it('a bad operand is refused with the line', () => {
    const r = apply(`${GROUP}move_entities m ids=[each 3] delta=[0,0,1]\n`);
    expect(r.error?.code).toBe('DESIGN_EXPR_TYPE');
    expect(r.error?.paths).toContain('line 5');
  });
});

describe('check of=alias[index]', () => {
  it('measures the indexed part, negative from the end, and an expression index', () => {
    const checks = checksOf(
      GROUP +
        [
          'param n = 3',
          'check min of=g[1] expect == [2.5, -0.5, -0.5]',
          'check max of=g[-1] expect == [6.5, 0.5, 0.5]',
          'check min of=g[n-3] expect == [-0.5, -0.5, -0.5]',
          'check volume of=g[2] expect == 1',
        ].join('\n'),
    );
    expect(checks.map((c) => c.pass)).toEqual([true, true, true, true]);
    expect(checks[0]?.of).toBe('g[1]');
  });

  it('an index outside the parts is DESIGN_INDEX_RANGE with its line; an unknown alias keeps its code', () => {
    const out = apply(`${GROUP}check volume of=g[9] expect == 1`);
    expect(out.error?.code).toBe('DESIGN_INDEX_RANGE');
    expect(out.error?.paths).toContain('line 5');
    expect(out.summary).toContain('g[9]');
    expect(apply(`${GROUP}check volume of=g[-4] expect == 1`).error?.code).toBe('DESIGN_INDEX_RANGE');
    expect(apply(`${GROUP}check volume of=nope[1] expect == 1`).error?.code).toBe('DESIGN_UNKNOWN_ALIAS');
  });
});
