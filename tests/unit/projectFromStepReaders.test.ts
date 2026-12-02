/**
 * `$fromStep` and the readers of featureHistory: a step recorded from a bound value looks exactly like the same step written with the literal
 * value (params unwrapped; `literalPaths` only tells replay which subtrees are data), so material carry, export_code, check_model and the
 * other params readers behave the same bound or unbound.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { registerCommands } from '@core/commands/commandTable';
import { defineCommand, z } from '@core/commands/schema';

const answers = defineCommand({
  name: 'zz_from_step_readers_probe',
  description: 'test only: read-only query answering a material name, a delta and strings that look like plan instructions',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc) => ({
    document: doc,
    summary: 'probe',
    affected: [],
    data: { material: 'steelX', delta: [1, 2, 3], list: [{ v: 1 }, { v: 9 }], text: '=1+1', user: { $literal: 'kept' } },
  }),
});
const store = defineCommand({
  name: 'zz_from_step_store',
  description: 'test only: mutating command that keeps its object param as the name of a new layer',
  params: z.object({ value: z.record(z.string(), z.unknown()).describe('any object') }),
  run: (doc, { value }) => {
    const id = `zz-${JSON.stringify(value)}`;
    const layer = { id, name: JSON.stringify(value), visible: true, locked: false };
    const layerOrder = doc.layerOrder.includes(id) ? doc.layerOrder : [...doc.layerOrder, id];
    return { document: { ...doc, layers: { ...doc.layers, [id]: layer }, layerOrder }, summary: 'stored', affected: [id] };
  },
});
registerCommands('test:from-step-readers', [answers as never, store as never]);

const query = { command: 'zz_from_step_readers_probe', params: {}, as: 'q' };
const ref = (path: string): Record<string, unknown> => ({ $fromStep: 'q', path });
const build = (actions: unknown[]): CadDocument => execute(createEmptyDocument(), 'build_project', { actions }).document;
const material = (name: unknown): Record<string, unknown> => ({
  command: 'create_material',
  params: { name, density: 7.85, densityUnit: 'g/cm^3' },
});
const move = (delta: unknown): Record<string, unknown> => ({ command: 'move_entities', params: { ids: ['$b'], delta } });
const box = { command: 'add_box', params: { size: [1, 1, 1] }, as: 'b' };

describe('$fromStep recorded steps are readable like unbound ones', () => {
  it('records the same params as the literal plan and lists the bound subtrees in literalPaths', () => {
    const bound = build([query, box, move(ref('delta'))]);
    const plain = build([box, move([1, 2, 3])]);
    expect(bound.featureHistory.map((step) => step.params)).toEqual(plain.featureHistory.map((step) => step.params));
    expect(bound.featureHistory.at(-1)?.literalPaths).toEqual(['delta']);
    expect(plain.featureHistory.at(-1)).not.toHaveProperty('literalPaths');
    expect(JSON.stringify(bound.featureHistory)).not.toContain('$literal');
  });

  it('suppressing a bound create_material removes the material like the unbound step (carry reads params.name)', () => {
    const suppress = (doc: CadDocument): string[] => {
      const step = doc.featureHistory.find((s) => s.name === 'create_material');
      const result = execute(doc, 'set_step_suppressed', { stepId: step?.id ?? '', suppressed: true });
      return Object.keys(result.document.materials);
    };
    const bound = build([query, material(ref('material'))]);
    const plain = build([material('steelX')]);
    expect(Object.keys(bound.materials)).toContain('steelX');
    expect(suppress(bound)).toEqual(suppress(plain));
    expect(suppress(bound)).not.toContain('steelX');
  });

  it.each(['cadquery', 'build123d', 'openscad', 'freecad'] as const)(
    'export_code (%s) of a bound move is the same as of the literal one',
    (language) => {
      const text = (doc: CadDocument): unknown => (execute(doc, 'export_code', { language }).data as { text: string }).text;
      const bound = build([query, box, move(ref('delta'))]);
      expect(text(bound)).toEqual(text(build([box, move([1, 2, 3])])));
    },
  );

  it('check_model reads the same issues from a bound and a literal history', () => {
    const issues = (doc: CadDocument): unknown => (execute(doc, 'check_model', {}).data as { issues: unknown[] }).issues;
    expect(issues(build([query, box, move(ref('delta'))]))).toEqual(issues(build([box, move([1, 2, 3])])));
  });

  it("edit_step_params on a bound step drops literalPaths (the new params are the user's own)", () => {
    const bound = build([query, box, move(ref('delta'))]);
    const step = bound.featureHistory.at(-1);
    const edited = execute(bound, 'edit_step_params', {
      stepId: step?.id ?? '',
      params: { ids: step?.params && (step.params as { ids: string[] }).ids, delta: [4, 5, 6] },
    });
    expect(edited.document.featureHistory.at(-1)).not.toHaveProperty('literalPaths');
    expect(edited.document.featureHistory.at(-1)?.params).toMatchObject({ delta: [4, 5, 6] });
  });

  it('squash_steps keeps a bound step literal (text that looks like =expr) and a user { $literal } as data', () => {
    const labels = (doc: CadDocument): unknown[] => doc.order.map((id) => (doc.entities[id] as { content?: unknown }).content);
    const text = (content: unknown): Record<string, unknown> => ({
      command: 'add_text',
      params: { content, position: [0, 0, 0], height: 1 },
    });
    const bound = build([query, text(ref('text')), text({ $literal: '$nothing' })]);
    const first = bound.featureHistory[0]?.id ?? '';
    const last = bound.featureHistory.at(-1)?.id ?? '';
    const squashed = execute(bound, 'squash_steps', { fromStepId: first, toStepId: last });
    expect(squashed.rejected, squashed.summary).toBeUndefined();
    expect(labels(squashed.document)).toEqual(['=1+1', '$nothing']);
    expect(labels(execute(squashed.document, 'replay_history', {}).document)).toEqual(['=1+1', '$nothing']);
  });

  it('squash_steps replays a stored user { $literal } (direct execute, unflagged step) without unwrapping it', () => {
    const names = (doc: CadDocument): string[] => Object.keys(doc.layers).filter((id) => id.startsWith('zz-'));
    const first = execute(createEmptyDocument(), 'zz_from_step_store', { value: { note: { $literal: '=1+1' } } }).document;
    const both = execute(first, 'zz_from_step_store', { value: { note: { $literal: '$x' } } }).document;
    const squashed = execute(both, 'squash_steps', {
      fromStepId: both.featureHistory[0]?.id ?? '',
      toStepId: both.featureHistory[1]?.id ?? '',
    });
    expect(squashed.rejected, squashed.summary).toBeUndefined();
    expect(names(squashed.document)).toEqual(names(both));
    expect(names(execute(squashed.document, 'replay_history', {}).document)).toEqual(names(both));
  });
});
