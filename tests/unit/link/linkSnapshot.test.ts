import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { instanceEntity } from '@core/commands/assembly/assemblies';
import {
  LINK_MAX_LEAVES,
  linkLimitProblem,
  LINK_MAX_TRIANGLES,
  snapshotDocument,
  snapshotTriangleCount,
} from '@core/commands/link/snapshot';
import { sourceDocument, sourceText } from '../../helpers/linkSource';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

/** A source with components `c0` (one box) .. `c<depth>`, each holding `fan` instances of the one below, and one top-level instance of the last. */
function nested(depth: number, fan: number): CadDocument {
  const base = sourceDocument(1);
  const box = Object.values(base.entities).find((entity) => entity.kind === 'box')!;
  const components: CadDocument['components'] = { c0: { id: 'c0', name: 'c0', entities: { [box.id]: box }, order: [box.id] } };
  for (let level = 1; level <= depth; level += 1) {
    const instances = Array.from({ length: fan }, (_, k) => instanceEntity(`i${level}.${k}`, `c${level - 1}`, [k, 0, 0], [0, 0, 0]));
    components[`c${level}`] = {
      id: `c${level}`,
      name: `c${level}`,
      entities: Object.fromEntries(instances.map((instance) => [instance.id, instance])),
      order: instances.map((instance) => instance.id),
    };
  }
  const top = instanceEntity('top', `c${depth}`, [0, 0, 0], [0, 0, 0]);
  return { ...createEmptyDocument(), units: 'm', components, entities: { top }, order: ['top'] };
}

describe('link snapshot', () => {
  it('re-keys nested components once and counts nested instances as leaves', () => {
    const source = nested(2, 2);
    const snapshot = snapshotDocument(source, 'link-1', 'comp-1', 'Nest');
    expect(typeof snapshot).not.toBe('string');
    if (typeof snapshot === 'string') return;
    expect(Object.keys(snapshot.components).sort()).toEqual(['comp-1', 'comp-1.c0', 'comp-1.c1', 'comp-1.c2']);
    expect(snapshotTriangleCount(snapshot.components, 'comp-1', null)).toBe(48);
  });

  it('links a nested source and keeps a component that two instances share', () => {
    const result = execute(host(), 'link_document', { name: 'Nest', text: sourceText(nested(2, 2)) });
    expect(result.rejected).toBeUndefined();
    expect((result.data as { triangles: number }).triangles).toBe(48);
  });

  it('refuses a component whose instance points back at the link main component', () => {
    const source = nested(1, 1);
    const back = instanceEntity('back', 'comp-1', [0, 0, 0], [0, 0, 0]);
    const cyclic: CadDocument = {
      ...source,
      components: { ...source.components, c0: { ...source.components['c0']!, entities: { back }, order: ['back'] } },
    };
    const snapshot = snapshotDocument(cyclic, 'link-1', 'comp-1', 'Loop');
    expect(typeof snapshot === 'string' && snapshot.includes('cycle')).toBe(true);
  });

  it('refuses instances that expand past the leaf limit without building them', () => {
    const source = nested(11, 3);
    const result = execute(host(), 'link_document', { name: 'Bomb', text: sourceText(source) });
    expect(result.error?.code).toBe('LINK_LIMIT');
    expect(result.summary).toContain(String(LINK_MAX_LEAVES));
    const snapshot = snapshotDocument(source, 'link-1', 'comp-1', 'Bomb');
    if (typeof snapshot === 'string') throw new Error(snapshot);
    expect(snapshotTriangleCount(snapshot.components, 'comp-1', null)).toBe(Number.POSITIVE_INFINITY);
  });

  it('words the limit message for triangles and for leaves', () => {
    expect(linkLimitProblem(LINK_MAX_TRIANGLES)).toBeNull();
    expect(linkLimitProblem(LINK_MAX_TRIANGLES + 1)).toContain('triangles');
    expect(linkLimitProblem(Number.POSITIVE_INFINITY)).toContain('leaf entities');
  });

  it('notes instance arrays that were not imported', () => {
    const arrayed = execute(nested(1, 1), 'add_instance_array', { componentId: 'c0', counts: [2, 1, 1], step: [2, 0, 0] }).document;
    const result = execute(host(), 'link_document', { name: 'Arr', text: sourceText(arrayed) });
    expect(result.summary).toContain('instance array(s) not imported');
  });
});
