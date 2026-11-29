/** VIS1-3: detach_array_instances, and delete_entities / move_entities on `<arrayId>#<i>` member refs (the table is re-packed; every reader sees the shorter array). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { instanceBoundsFromDoc } from '@core/geometry/bounds';
import { decodedTransforms, eachMemberBounds, memberAsInstance } from '@core/geometry/instanceArrays';
import { planScene } from '@core/geometry/renderPlan';
import { instanceMemberId, type InstanceArray } from '@core/model/instanceArray';
import type { ReviewIssue, ReviewModel } from '@core/model/review';
import { createEmptyDocument, type CadDocument, type InstanceEntity } from '@core/model/types';
import { apply, ok } from '../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';

const CAMERA = { projection: 'perspective', eye: [0, 0, 100], direction: [0, 0, -1], up: [0, 1, 0], fovDeg: 45 } as const;

function arrayDoc(counts: [number, number, number] = [4, 1, 1]): { doc: CadDocument; arrayId: string } {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
  doc = apply(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' });
  doc = apply(doc, 'add_instance_array', {
    componentId: 'bolt',
    counts,
    step: [10, 0, 0],
    rotation: [0, 0, 0.5],
    scale: [1, 2, 1],
    color: '#112233',
  });
  return { doc, arrayId: Object.keys(doc.instanceArrays ?? {})[0] as string };
}

const xs = (doc: CadDocument, arrayId: string): number[] => {
  const table = decodedTransforms(doc.instanceArrays?.[arrayId] as InstanceArray) as Float64Array;
  return Array.from({ length: table.length / 6 }, (_, i) => table[i * 6] as number);
};

describe('detach_array_instances', () => {
  it('turns chosen members into instances with the same world box, layer, colour and scale; the array keeps the rest', () => {
    const { doc, arrayId } = arrayDoc();
    const before = doc.instanceArrays?.[arrayId] as InstanceArray;
    const memberBox = (index: number): unknown => {
      let found: unknown;
      eachMemberBounds(doc, before, decodedTransforms(before) as Float64Array, (i, b) => {
        if (i === index) found = b;
      });
      return found;
    };
    const result = ok(doc, 'detach_array_instances', { arrayId, members: [2, 0, 2] });
    expect(result.affected).toHaveLength(2);
    expect(result.document.order.slice(-2)).toEqual(result.affected);
    const [first, second] = result.affected.map((id) => result.document.entities[id] as InstanceEntity);
    expect(first).toMatchObject({ kind: 'instance', componentId: 'bolt', color: '#112233', scale: [1, 2, 1], rotation: [0, 0, 0.5] });
    expect(first?.id).toMatch(/^instance-\d+\.\d+$/);
    expect(first?.position[0]).toBe(0);
    expect(second?.position[0]).toBe(20);
    expect(instanceBoundsFromDoc(first as InstanceEntity, result.document)).toEqual(memberBox(0));
    expect(instanceBoundsFromDoc(second as InstanceEntity, result.document)).toEqual(memberBox(2));
    expect(result.document.instanceArrays?.[arrayId]?.count).toBe(2);
    expect(xs(result.document, arrayId)).toEqual([10, 30]);
    expect(result.summary).toContain('2 member(s) remain');
    expect(result.document.instanceArrays?.[arrayId]).not.toBe(before);
  });

  it('is pure and replays with the same ids', () => {
    const { doc, arrayId } = arrayDoc();
    expectPure(doc, () => execute(doc, 'detach_array_instances', { arrayId, members: [1] }));
    const a = execute(doc, 'detach_array_instances', { arrayId, members: [1] });
    const b = execute(doc, 'detach_array_instances', { arrayId, members: [1] });
    expect(a.affected).toEqual(b.affected);
  });

  it('detaches everything by default or with "all" and removes the emptied array and the slice', () => {
    const { doc, arrayId } = arrayDoc([2, 1, 1]);
    for (const params of [{ arrayId }, { arrayId, members: 'all' }]) {
      const result = ok(doc, 'detach_array_instances', params);
      expect(result.affected).toHaveLength(2);
      expect(result.document.instanceArrays).toBeUndefined();
      expect(result.summary).toContain('removed');
    }
  });

  it('refuses unknown arrays, empty lists, out-of-range members and over-large requests as a no-op', () => {
    const { doc, arrayId } = arrayDoc();
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId: 'nope' }), doc, "no instance array 'nope'");
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [] }), doc, 'members is empty');
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [9] }), doc, 'no member in range');
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [-1] }), doc);
    const big = arrayDoc([101, 101, 1]);
    expectNoOp(execute(big.doc, 'detach_array_instances', { arrayId: big.arrayId }), big.doc, 'MAX_BATCH_IDS');
    const broken = {
      ...doc,
      instanceArrays: { [arrayId]: { ...(doc.instanceArrays?.[arrayId] as InstanceArray), transforms: 'AAAA' } },
    } as CadDocument;
    expectNoOp(execute(broken, 'detach_array_instances', { arrayId }), broken, 'not decodable');
    const partial = execute(doc, 'detach_array_instances', { arrayId, members: [0, 9] });
    expect(partial.affected).toHaveLength(1);
    expect(partial.summary).toContain('Skipped out of range: [9]');
  });

  it('remaps selection and review references to the surviving members and drops the removed ones', () => {
    const { doc: base, arrayId } = arrayDoc();
    const ref = (i: number): string => instanceMemberId(arrayId, i);
    let doc = apply(base, 'set_selection', { ids: [ref(0), ref(1), ref(3)] });
    doc = apply(doc, 'save_viewpoint', {
      name: 'v',
      camera: CAMERA,
      selection: [ref(1), ref(2)],
      visibility: { defaultVisible: true, exceptions: [ref(3), ref(0)] },
    });
    doc = apply(doc, 'create_review_issue', { title: 't' });
    const [issueId] = Object.keys(doc.review?.issues ?? {}) as [string];
    const issue = doc.review?.issues[issueId] as ReviewIssue;
    doc = { ...doc, review: { ...(doc.review as ReviewModel), issues: { [issueId]: { ...issue, entityIds: [ref(0), ref(3)] } } } };
    const result = ok(doc, 'detach_array_instances', { arrayId, members: [0, 2] });
    const next = result.document;
    expect(next.selection).toEqual([ref(0), ref(1)]);
    const viewpoint = Object.values(next.review?.viewpoints ?? {})[0];
    expect(viewpoint?.selection).toEqual([ref(0)]);
    expect(viewpoint?.visibility?.exceptions).toEqual([ref(1)]);
    expect(Object.values(next.review?.issues ?? {})[0]?.entityIds).toEqual([ref(1)]);
    expect(execute(next, 'check_review', {}).document).toBeDefined();
    const reloaded = deserializeDocument(serializeDocument(next));
    expect(reloaded.instanceArrays?.[arrayId]?.count).toBe(2);
  });
});

describe('readers of a detached array', () => {
  it('planScene, the packed table, bill_of_materials and a save / load round trip see the shorter array', () => {
    const { doc, arrayId } = arrayDoc();
    const next = apply(doc, 'detach_array_instances', { arrayId, members: [1] });
    const array = next.instanceArrays?.[arrayId] as InstanceArray;
    expect(memberAsInstance(array, 2)?.position[0]).toBe(30);
    expect(memberAsInstance(array, 3)).toBeNull();
    expect(planScene(next).instances.length).toBe(planScene(doc).instances.length);
    const bom = ok(next, 'bill_of_materials', {}).data as { totalInstances: number };
    expect(bom.totalInstances).toBe(5);
    expect(deserializeDocument(serializeDocument(next)).instanceArrays?.[arrayId]?.count).toBe(3);
  });

  it('exports and render_stats count the remaining members only', () => {
    const { doc, arrayId } = arrayDoc();
    const next = apply(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 0), instanceMemberId(arrayId, 1)] });
    expect(planScene(next).instances.length).toBe(planScene(doc).instances.length - 2);
    const obj = ok(next, 'export_obj', { entityIds: [arrayId] });
    expect(obj.summary).toContain('2 members');
  });
});

describe('delete_entities / move_entities with member refs', () => {
  it('delete removes the member from its array, clears it from the selection and keeps real entities', () => {
    const { doc: base, arrayId } = arrayDoc();
    const boxId = base.order[0] as string;
    const doc = apply(base, 'set_selection', { ids: [instanceMemberId(arrayId, 1), instanceMemberId(arrayId, 3)] });
    expectPure(doc, () => execute(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 1), instanceMemberId(arrayId, 99)] }));
    const result = ok(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 1), instanceMemberId(arrayId, 99), boxId] });
    expect(result.document.instanceArrays?.[arrayId]?.count).toBe(3);
    expect(xs(result.document, arrayId)).toEqual([0, 20, 30]);
    expect(result.document.selection).toEqual([instanceMemberId(arrayId, 2)]);
    expect(result.document.entities[boxId]).toBeUndefined();
    expect(result.affected).toEqual([boxId]);
    expect(result.summary).toContain(`array member [${instanceMemberId(arrayId, 1)}]`);
    expect(result.summary).toContain('Skipped missing');
  });

  it('delete of every member removes the array; only unknown members is a no-op', () => {
    const { doc, arrayId } = arrayDoc([2, 1, 1]);
    const result = ok(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 0), instanceMemberId(arrayId, 1)] });
    expect(result.document.instanceArrays).toBeUndefined();
    expect(result.document.entities).toEqual(doc.entities);
    expectNoOp(execute(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 5), 'ghost#0'] }), doc, 'no listed entity exists');
  });

  it('move detaches the member into an instance and moves it; the rest of the array stays put', () => {
    const { doc, arrayId } = arrayDoc();
    const result = ok(doc, 'move_entities', { ids: [instanceMemberId(arrayId, 2)], delta: [0, 5, 7] });
    expect(result.affected).toHaveLength(1);
    const moved = result.document.entities[result.affected[0] as string] as InstanceEntity;
    expect(moved.kind).toBe('instance');
    expect(moved.position).toEqual([20, 5, 7]);
    expect(result.document.instanceArrays?.[arrayId]?.count).toBe(3);
    expect(result.summary).toContain('detach_array_instances');
    expectNoOp(execute(doc, 'move_entities', { ids: [instanceMemberId(arrayId, 9)], delta: [1, 0, 0] }), doc);
  });

  it('duplicate_entities still treats member refs as missing', () => {
    const { doc, arrayId } = arrayDoc();
    expectNoOp(execute(doc, 'duplicate_entities', { ids: [instanceMemberId(arrayId, 0)] }), doc, 'no listed entity exists');
  });
});

describe('member refs across arrays and bad tables', () => {
  it('only the touched array renumbers: refs to another array, and viewpoints without selection, stay as they are', () => {
    const { doc: base, arrayId } = arrayDoc([3, 1, 1]);
    const withSecond = apply(base, 'add_instance_array', { componentId: 'bolt', counts: [2, 1, 1], step: [5, 0, 0] });
    const other = Object.keys(withSecond.instanceArrays ?? {}).find((id) => id !== arrayId) as string;
    let doc = apply(withSecond, 'set_selection', { ids: [instanceMemberId(other, 1), instanceMemberId(arrayId, 2)] });
    doc = apply(doc, 'save_viewpoint', { name: 'bare', camera: CAMERA });
    const result = ok(doc, 'delete_entities', { ids: [instanceMemberId(arrayId, 0)] });
    expect(result.document.selection).toEqual([instanceMemberId(other, 1), instanceMemberId(arrayId, 1)]);
    expect(result.document.instanceArrays?.[other]).toBe(doc.instanceArrays?.[other]);
    expect(Object.values(result.document.review?.viewpoints ?? {})[0]?.selection).toBeUndefined();
  });

  it('a member ref of an array whose table cannot be decoded is unknown, not an edit', () => {
    const { doc, arrayId } = arrayDoc();
    const broken = {
      ...doc,
      instanceArrays: { [arrayId]: { ...(doc.instanceArrays?.[arrayId] as InstanceArray), transforms: 'AAAA' } },
    } as CadDocument;
    expectNoOp(execute(broken, 'delete_entities', { ids: [instanceMemberId(arrayId, 0)] }), broken, 'no listed entity exists');
  });

  it('a document with no review slice detaches without creating one', () => {
    const { doc, arrayId } = arrayDoc();
    expect(doc.review).toBeUndefined();
    expect(apply(doc, 'detach_array_instances', { arrayId, members: [0] }).review).toBeUndefined();
  });
});
