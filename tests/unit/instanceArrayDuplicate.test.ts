/** VIS1-CLI: duplicate_entities on `<arrayId>#<i>` member refs. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { memberAsInstance } from '@core/geometry/instanceArrays';
import { instanceMemberId, type InstanceArray } from '@core/model/instanceArray';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply, ok } from '../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';

function arrayDoc(): { doc: CadDocument; arrayId: string } {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
  doc = apply(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' });
  doc = apply(doc, 'add_instance_array', {
    componentId: 'bolt',
    counts: [4, 1, 1],
    step: [10, 0, 0],
    rotation: [0, 0, 0.5],
    scale: [1, 2, 1],
    color: '#112233',
  });
  return { doc, arrayId: Object.keys(doc.instanceArrays ?? {})[0] as string };
}
const ref = instanceMemberId;

describe('duplicate_entities on array members', () => {
  it('copies members into ordinary instances at world transform + offset; the array is unchanged', () => {
    const { doc, arrayId } = arrayDoc();
    const array = doc.instanceArrays?.[arrayId] as InstanceArray;
    const result = ok(doc, 'duplicate_entities', { ids: [ref(arrayId, 2), ref(arrayId, 0)], offset: [0, 5, 0] });
    expect(result.affected).toHaveLength(2);
    expect(result.document.instanceArrays).toBe(doc.instanceArrays);
    expect(result.document.order.slice(-2)).toEqual(result.affected);
    result.affected.forEach((id, k) => {
      const source = memberAsInstance(array, k === 0 ? 0 : 2);
      expect(id).toMatch(/^instance-/);
      expect(result.document.entities[id]).toMatchObject({
        kind: 'instance',
        componentId: 'bolt',
        layerId: source?.layerId,
        color: '#112233',
        scale: [1, 2, 1],
        rotation: source?.rotation,
        position: [source?.position[0] ?? 0, (source?.position[1] ?? 0) + 5, source?.position[2]],
      });
    });
  });

  it('mixes entities and members, reports missing refs by name, and is pure', () => {
    const { doc, arrayId } = arrayDoc();
    const omitted = apply(doc, 'delete_entities', { ids: [ref(arrayId, 1)] });
    const box = Object.keys(doc.entities)[0] as string;
    expectPure(omitted, () => execute(omitted, 'duplicate_entities', { ids: [box, ref(arrayId, 3)] }));
    const result = ok(omitted, 'duplicate_entities', { ids: [box, ref(arrayId, 3), ref(arrayId, 1), ref(arrayId, 9)] });
    expect(result.affected).toHaveLength(2);
    expect(result.summary).toContain(`Skipped missing: [${ref(arrayId, 1)}, ${ref(arrayId, 9)}]`);
    expect(result.summary).toContain('1 array member');
  });

  it('no-ops when only omitted or out-of-range refs are listed', () => {
    const { doc, arrayId } = arrayDoc();
    const omitted = apply(doc, 'delete_entities', { ids: [ref(arrayId, 1)] });
    expectNoOp(execute(omitted, 'duplicate_entities', { ids: [ref(arrayId, 1), ref(arrayId, 9)] }), omitted, 'no listed entity exists');
  });

  it('replays to the same ids', () => {
    const { doc: base, arrayId } = arrayDoc();
    let doc = apply(base, 'duplicate_entities', { ids: [ref(arrayId, 1)], offset: [0, 3, 0] });
    doc = apply(doc, 'duplicate_entities', { ids: [ref(arrayId, 2), ref(arrayId, 3)] });
    const replayed = ok(doc, 'replay_history', {}).document;
    expect(replayed.order).toEqual(doc.order);
    for (const id of doc.order) expect(replayed.entities[id]).toEqual(doc.entities[id]);
  });

  it('lists the entity copy first, then the member copies by ascending index', () => {
    const { doc, arrayId } = arrayDoc();
    const box = Object.keys(doc.entities)[0] as string;
    const result = ok(doc, 'duplicate_entities', { ids: [box, ref(arrayId, 2), ref(arrayId, 0)] });
    const [copy, first, second] = result.affected.map((id) => result.document.entities[id]);
    const array = doc.instanceArrays?.[arrayId] as InstanceArray;
    expect(copy?.position).toEqual(doc.entities[box]?.position);
    expect(first?.position).toEqual(memberAsInstance(array, 0)?.position);
    expect(second?.position).toEqual(memberAsInstance(array, 2)?.position);
    expect(result.affected[0]).toMatch(/\.1$/);
    expect(result.affected[1]).toMatch(/\.2$/);
    expect(result.affected[2]).toMatch(/\.3$/);
  });
});
