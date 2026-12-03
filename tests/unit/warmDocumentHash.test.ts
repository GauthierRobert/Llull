import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { documentHash, documentHashSteps } from '@protocol/liveSync';
import { warmDocumentHash } from '@ui/store/warmDocumentHash';
import { hashText, hashTextSteps } from '@lib/hash';

function boxes(count: number): CadDocument {
  let doc = createEmptyDocument();
  for (let i = 0; i < count; i++) doc = execute(doc, 'add_box', { size: [1, 1, 1], position: [i, 0, 0] }).document;
  return doc;
}

/** A structurally equal copy with fresh object identities (no cached part or field hash). */
const fresh = (doc: CadDocument): CadDocument => structuredClone(doc);

describe('stepwise document hash', () => {
  it('yields between parts and ends on the same hash as documentHash', () => {
    const doc = boxes(12);
    const expected = documentHash(doc);
    const steps = documentHashSteps(fresh(doc), 5);
    let yields = 0;
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) yields++;
    expect(step.value).toBe(expected);
    expect(yields).toBeGreaterThan(2);
  });

  it('warms the hash in slices until done, and a newer document cancels the older warm-up', () => {
    const tasks: Array<() => void> = [];
    const schedule = (task: () => void): void => void tasks.push(task);
    const older = fresh(boxes(3));
    const newer = fresh(boxes(4));
    warmDocumentHash(older, schedule);
    warmDocumentHash(newer, schedule);
    while (tasks.length > 0) tasks.shift()?.();
    // The newer one is cached (its steps end at once); the older one was dropped before its first slice.
    expect(documentHashSteps(newer).next()).toEqual({ done: true, value: documentHash(newer) });
    expect(documentHashSteps(older).next().done).toBe(false);
  });
});

describe('stepwise text hash', () => {
  it('equals hashText for every step size, and yields between steps', () => {
    const text = 'llull ✓ plant '.repeat(37);
    for (const size of [1, 7, 64, text.length, text.length + 5]) {
      const steps = hashTextSteps(text, size);
      let yields = 0;
      let step = steps.next();
      for (; step.done !== true; step = steps.next()) yields++;
      expect(step.value).toBe(hashText(text));
      expect(yields).toBe(Math.ceil(text.length / size) - 1);
    }
    expect(hashTextSteps('', 4).next()).toEqual({ done: true, value: hashText('') });
  });
});

describe('per-component hashing', () => {
  it('changes with any component, and agrees for a re-parsed copy', () => {
    const base = boxes(1);
    const withComponents = (size: number): CadDocument =>
      ({ ...base, components: { pump: { name: 'pump', size }, valve: { name: 'valve', size: 2 } } }) as unknown as CadDocument;
    const a = withComponents(1);
    expect(documentHash(a)).not.toBe(documentHash(withComponents(3)));
    expect(documentHash(fresh(a))).toBe(documentHash(a));
    expect(documentHash(a)).not.toBe(documentHash(base));
  });
});
