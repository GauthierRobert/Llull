/** `$fromStep` plan data binding (TR-SCN-03): one step's `data` read at a dotted path into a later step's params. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { registerCommands } from '@core/commands/commandTable';
import { defineCommand, z } from '@core/commands/schema';
import { expectPure } from '../helpers/expectNoOp';

interface Step {
  ok: boolean;
  summary: string;
  command: string;
  error?: { code: string; paths: string[]; detail?: { reason: string } };
}
interface Plan {
  steps: Step[];
  failedAt: number | null;
  issues?: string[];
}

const probe = defineCommand({
  name: 'zz_from_step_probe',
  description: 'test only: read-only query answering a fixed nested data object',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc) => ({
    document: doc,
    summary: 'probe',
    affected: [],
    data: { n: 7, size: [2, 3, 4], nested: { list: [{ v: 1 }, { v: 9 }], text: 'a' }, extra: { tag: '$p', expr: '=1+1' } },
  }),
});
registerCommands('test:from-step', [probe as never]);

const query = { command: 'zz_from_step_probe', params: {}, as: 'q' };
const box = (size: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  command: 'add_box',
  params: { size, ...extra },
  as: 'b',
});
const ref = (path: string, alias = 'q'): Record<string, unknown> => ({ $fromStep: alias, path });
const run = (doc: CadDocument, actions: unknown[], validate = false): ReturnType<typeof execute> =>
  execute(doc, 'build_project', { actions, validate });
const plan = (result: ReturnType<typeof execute>): Plan => result.data as Plan;

describe('build_project $fromStep', () => {
  it('binds an array (whole), a scalar and an object at a numeric index into later params', () => {
    const doc = createEmptyDocument();
    const result = run(doc, [query, box(ref('size'), { position: [ref('nested.list.1.v'), ref('n'), 0] })]);
    expect(plan(result).failedAt).toBeNull();
    const entity = result.document.entities['b-1'] ?? Object.values(result.document.entities)[0];
    expect(entity).toMatchObject({ size: [2, 3, 4], position: [9, 7, 0] });
    expect(result.document.order).toHaveLength(1);
  });

  it('copies deep values (the bound array never aliases the earlier step data)', () => {
    const catcher = defineCommand({
      name: 'zz_from_step_alias',
      description: 'test only: echoes its array param as data',
      annotations: { readOnly: true },
      params: z.object({ value: z.array(z.number()).describe('numbers') }),
      run: (doc, { value }) => ({ document: doc, summary: 'echo', affected: [], data: value }),
    });
    registerCommands('test:from-step-alias', [catcher as never]);
    const steps = plan(
      run(createEmptyDocument(), [
        query,
        { command: 'zz_from_step_alias', params: { value: ref('size') }, as: 'e' },
        { command: 'zz_from_step_alias', params: { value: { $fromStep: 'e' } } },
      ]),
    ).steps as unknown as { data: number[] }[];
    expect(steps[1]?.data).toEqual([2, 3, 4]);
    expect(steps[2]?.data).toEqual([2, 3, 4]);
    expect(steps[1]?.data).not.toBe(steps[2]?.data);
  });

  it('does not interpret strings inside bound data as aliases or expressions', () => {
    const catcher = defineCommand({
      name: 'zz_from_step_catch',
      description: 'test only: echoes its object param as data',
      annotations: { readOnly: true },
      params: z.object({ value: z.record(z.string(), z.unknown()).describe('any object') }),
      run: (doc, { value }) => ({ document: doc, summary: 'caught', affected: [], data: value }),
    });
    registerCommands('test:from-step-catch', [catcher as never]);
    const result = run(createEmptyDocument(), [query, { command: 'zz_from_step_catch', params: { value: ref('extra') } }]);
    expect((plan(result) as unknown as { steps: { data: unknown }[] }).steps[1]?.data).toEqual({ tag: '$p', expr: '=1+1' });
  });

  it('is pure and records the resolved params of the target step', () => {
    const doc = createEmptyDocument();
    expectPure(doc, () => run(doc, [query, box(ref('size'))]));
    const result = run(doc, [query, box(ref('size'))]);
    expect(result.document.featureHistory.at(-1)?.params).toMatchObject({ size: [2, 3, 4] });
    expect(JSON.stringify(result.document.featureHistory)).not.toContain('$fromStep');
  });

  it('refuses an unknown alias, naming alias and path, and leaves the document unchanged', () => {
    const doc = createEmptyDocument();
    const result = run(doc, [query, box(ref('size', 'nope'))]);
    expect(result.document).toBe(doc);
    expect(plan(result).failedAt).toBe(1);
    const step = plan(result).steps.at(-1);
    expect(step?.error?.code).toBe('PLAN_FROM_STEP_UNRESOLVED');
    expect(step?.error?.detail?.reason).toContain('"nope"');
    expect(step?.summary).toContain('"size"');
  });

  it('refuses a reference to a LATER step and to a step that returned no data', () => {
    const doc = createEmptyDocument();
    const later = run(doc, [box(ref('size')), query]);
    expect(plan(later).steps[0]?.error?.code).toBe('PLAN_FROM_STEP_UNRESOLVED');
    expect(later.document).toBe(doc);
    const noData = run(doc, [box([1, 1, 1]), box(ref('size', 'b'))]);
    expect(plan(noData).failedAt).toBe(1);
    expect(plan(noData).steps.at(-1)?.error?.code).toBe('PLAN_FROM_STEP_UNRESOLVED');
  });

  it.each(['missing', 'size.7', 'nested.list.x', 'n.deeper', 'nested..list', '__proto__', 'nested.constructor', 'a.prototype.b'])(
    'refuses path "%s"',
    (path) => {
      const result = run(createEmptyDocument(), [query, box(ref(path))]);
      expect(plan(result).steps.at(-1)?.error?.code).toBe('PLAN_FROM_STEP_UNRESOLVED');
      expect(result.document.order).toEqual([]);
    },
  );

  it('refuses an over-long or over-deep path', () => {
    expect(plan(run(createEmptyDocument(), [query, box(ref('a'.repeat(201)))])).steps.at(-1)?.error?.code).toBe(
      'PLAN_FROM_STEP_UNRESOLVED',
    );
    expect(plan(run(createEmptyDocument(), [query, box(ref(Array(17).fill('a').join('.')))])).steps.at(-1)?.error?.code).toBe(
      'PLAN_FROM_STEP_UNRESOLVED',
    );
  });

  it('hands a wrong-typed bound value to the target command as a normal param refusal', () => {
    const doc = createEmptyDocument();
    const result = run(doc, [query, box(ref('nested.text'))]);
    expect(result.document).toBe(doc);
    expect(plan(result).steps.at(-1)?.error?.code).not.toBe('PLAN_FROM_STEP_UNRESOLVED');
    expect(plan(result).steps.at(-1)?.ok).toBe(false);
  });

  it('a rebound alias takes the newest data; one rebound without data is no longer readable', () => {
    const result = run(createEmptyDocument(), [query, { ...box([1, 1, 1]), as: 'q' }, box(ref('size'))]);
    expect(plan(result).steps.at(-1)?.error?.code).toBe('PLAN_FROM_STEP_UNRESOLVED');
  });

  it('works inside a loop and freezes outer data so the recorded loop replays without the query', () => {
    const actions = [
      query,
      { repeat: { count: 2, as: 'k' }, actions: [{ command: 'add_box', params: { size: ref('size'), position: ['=k * 10', 0, 0] } }] },
    ];
    const result = run(createEmptyDocument(), actions);
    expect(plan(result).failedAt).toBeNull();
    expect(result.document.order).toHaveLength(2);
    expect(JSON.stringify(result.document.featureHistory)).not.toContain('$fromStep');
    const replayed = execute(result.document, 'replay_history', {});
    expect(replayed.document.order).toEqual(result.document.order);
    expect(replayed.document.entities).toEqual(result.document.entities);
  });

  it('validate mode accepts an earlier alias and flags an unknown alias or a prototype path without running anything', () => {
    const doc = createEmptyDocument();
    expect(plan(run(doc, [query, box(ref('size'))], true)).issues).toEqual([]);
    const bad = plan(run(doc, [query, box(ref('size', 'nope')), box(ref('__proto__'))], true)).issues ?? [];
    expect(bad).toHaveLength(2);
    expect(bad[0]).toContain('undefined alias "nope"');
    expect(bad[1]).toContain('not allowed');
    expect(plan(run(doc, [box(ref('size', 'b'))], true)).issues?.[0]).toContain('undefined alias "b"');
  });
});
