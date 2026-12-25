import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { StepOrigin } from '@core/model/stepOrigin';
import { applyLiveCommand, documentHash } from '@protocol/liveSync';

const ORIGIN: StepOrigin = { source: 'cli', at: '2026-12-24T10:00:00.000Z' };
const LATER: StepOrigin = { source: 'app', at: '2026-12-24T11:00:00.000Z' };
const box = { command: 'add_box', params: { size: [1, 2, 3] } };

const run = (doc: CadDocument, name: string, params: unknown, origin?: StepOrigin): CadDocument =>
  execute(doc, name, params, { ...defaultContext(), ...(origin === undefined ? {} : { origin }) }).document;

describe('step origin: who made a step, when, and as part of which plan', () => {
  it('records nothing when the host gives no origin', () => {
    const doc = run(createEmptyDocument(), 'build_project', { title: 'Plate', actions: [box] });
    expect(doc.featureHistory[0]).not.toHaveProperty('origin');
  });

  it('records the origin on a single command, without a plan', () => {
    expect(run(createEmptyDocument(), 'add_box', box.params, ORIGIN).featureHistory[0]?.origin).toEqual(ORIGIN);
  });

  it('gives every step of a plan the same plan id, title and reason', () => {
    const before = run(createEmptyDocument(), 'add_box', box.params, ORIGIN);
    const loop = { repeat: { count: 2 }, actions: [box] };
    const doc = run(before, 'build_project', { title: 'Two plates', reason: 'You asked for a pair.', actions: [box, loop, box] }, ORIGIN);
    const steps = doc.featureHistory.slice(1);
    expect(steps.length).toBeGreaterThan(2);
    for (const step of steps)
      expect(step.origin).toEqual({ ...ORIGIN, plan: steps[0]?.id, title: 'Two plates', reason: 'You asked for a pair.' });
  });

  it('keeps a plan inside a plan part of the outer one', () => {
    const inner = { command: 'build_project', params: { title: 'Inner', actions: [box] } };
    const doc = run(createEmptyDocument(), 'build_project', { title: 'Outer', actions: [box, inner] }, ORIGIN);
    expect(doc.featureHistory.map((step) => step.origin?.title)).toEqual(['Outer', 'Outer']);
  });

  it('cuts a title and a reason that are reports', () => {
    const origin = run(createEmptyDocument(), 'build_project', { title: 'a'.repeat(500), reason: 'b'.repeat(900), actions: [box] }, ORIGIN)
      .featureHistory[0]?.origin;
    expect([origin?.title?.length, origin?.reason?.length]).toEqual([120, 400]);
  });

  it('survives a replay, and an edit says who changed the step without hiding who made it', () => {
    const made = run(createEmptyDocument(), 'build_project', { title: 'Plate', actions: [box, box] }, ORIGIN);
    const edited = run(made, 'edit_step_params', { stepId: 'step-1', params: { size: [4, 5, 6] } }, LATER);
    expect(edited.featureHistory.map((step) => step.origin?.title)).toEqual(['Plate', 'Plate']);
    expect(edited.featureHistory[0]?.edited).toEqual(LATER);
    expect(edited.featureHistory[1]).not.toHaveProperty('edited');
  });

  it('a squash keeps the first origin and an inserted step has its own', () => {
    const made = run(createEmptyDocument(), 'build_project', { title: 'Plate', actions: [box] }, ORIGIN);
    const inserted = run(made, 'insert_step', { name: 'add_box', params: box.params }, LATER);
    expect(inserted.featureHistory[1]?.origin).toEqual(LATER);
    const pair = run(
      run(createEmptyDocument(), 'add_layer', { name: 'a' }, ORIGIN),
      'set_parameter',
      { name: 'b', expression: '2' },
      LATER,
    );
    const squashed = run(pair, 'squash_steps', { fromStepId: 'step-1', toStepId: 'step-2' }, LATER);
    expect(squashed.featureHistory).toHaveLength(1);
    expect(squashed.featureHistory[0]?.origin).toEqual(ORIGIN);
  });

  it('is saved with the document; a malformed one is refused on load', () => {
    const doc = run(createEmptyDocument(), 'build_project', { title: 'Plate', actions: [box] }, ORIGIN);
    const json = serializeDocument(doc);
    expect(deserializeDocument(json).featureHistory[0]?.origin).toEqual(doc.featureHistory[0]?.origin);
    expect(() =>
      deserializeDocument(json.replace('"source":"cli"', '"source":"root"').replace('"source": "cli"', '"source": "root"')),
    ).toThrow(/origin is malformed/);
  });

  it('live sync: the client records the origin of the event, and the hash does not depend on it', () => {
    const base = createEmptyDocument();
    const params = { title: 'Plate', actions: [box] };
    const server = run(base, 'build_project', params, ORIGIN);
    const stateHash = documentHash(server);
    expect(stateHash).toBe(documentHash(run(base, 'build_project', params)));
    const applied = applyLiveCommand(base, 0, { epoch: 'e', seq: 1, name: 'build_project', params, stateHash, origin: ORIGIN });
    expect(applied.ok).toBe(true);
    expect('document' in applied ? applied.document.featureHistory[0]?.origin : null).toEqual(server.featureHistory[0]?.origin);
  });
});
