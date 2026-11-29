/** VIS1-3: detach_array_instances, and delete_entities / move_entities on `<arrayId>#<i>` member refs (tombstones: `omitted` indices, table bytes and other member indices unchanged). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { instanceBoundsFromDoc } from '@core/geometry/bounds';
import { decodedTransforms, eachMemberBounds, isSelectableRef, memberAsInstance } from '@core/geometry/instanceArrays';
import { instanceArraysBounds } from '@core/geometry/instanceArrayScene';
import { planScene } from '@core/geometry/renderPlan';
import { instanceMemberId, liveMemberCount, type InstanceArray } from '@core/model/instanceArray';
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
  return { doc, arrayId: Object.keys(doc.instanceArrays?.valueOf() ?? {})[0] as string };
}

const arrayOf = (doc: CadDocument, arrayId: string): InstanceArray => doc.instanceArrays?.[arrayId] as InstanceArray;
const ref = (arrayId: string, index: number): string => instanceMemberId(arrayId, index);

/** Present members of an array: `[index, x]` pairs from the decoded table. */
function liveRows(doc: CadDocument, arrayId: string): Array<[number, number]> {
  const array = arrayOf(doc, arrayId);
  const rows: Array<[number, number]> = [];
  for (let index = 0; index < array.count; index++) {
    const member = memberAsInstance(array, index);
    if (member !== null) rows.push([index, member.position[0]]);
  }
  return rows;
}

describe('detach_array_instances', () => {
  it('turns chosen members into instances with the same world box, layer, colour and scale; the table and the other indices stay', () => {
    const { doc, arrayId } = arrayDoc();
    const before = arrayOf(doc, arrayId);
    const boxOfMember = (index: number): unknown => {
      let found: unknown;
      eachMemberBounds(doc, before, decodedTransforms(before) as Float64Array, (i, b) => {
        if (i === index) found = b;
      });
      return found;
    };
    const result = ok(doc, 'detach_array_instances', { arrayId, members: [2, 0, 2] });
    expect(result.affected).toHaveLength(3);
    expect(result.affected.at(-1)).toBe(arrayId);
    const ids = result.affected.slice(0, 2);
    expect(result.document.order.slice(-2)).toEqual(ids);
    const [first, second] = ids.map((id) => result.document.entities[id] as InstanceEntity);
    expect(first).toMatchObject({ kind: 'instance', componentId: 'bolt', color: '#112233', scale: [1, 2, 1], rotation: [0, 0, 0.5] });
    expect(first?.id).toMatch(/^instance-\d+\.\d+$/);
    expect([first?.position[0], second?.position[0]]).toEqual([0, 20]);
    expect(instanceBoundsFromDoc(first as InstanceEntity, result.document)).toEqual(boxOfMember(0));
    expect(instanceBoundsFromDoc(second as InstanceEntity, result.document)).toEqual(boxOfMember(2));
    const after = arrayOf(result.document, arrayId);
    expect(after.transforms).toBe(before.transforms);
    expect([after.count, after.omitted, liveMemberCount(after)]).toEqual([4, [0, 2], 2]);
    expect(liveRows(result.document, arrayId)).toEqual([
      [1, 10],
      [3, 30],
    ]);
    expect(result.summary).toContain('2 member(s) remain at their old indices');
  });

  it('is pure and re-mints the same ids', () => {
    const { doc, arrayId } = arrayDoc();
    expectPure(doc, () => execute(doc, 'detach_array_instances', { arrayId, members: [1] }));
    const a = execute(doc, 'detach_array_instances', { arrayId, members: [1] });
    expect(execute(doc, 'detach_array_instances', { arrayId, members: [1] }).affected).toEqual(a.affected);
  });

  it('detaches everything by default or with "all" and removes the array with its slice; a second detach skips removed rows', () => {
    const { doc, arrayId } = arrayDoc([2, 1, 1]);
    for (const params of [{ arrayId }, { arrayId, members: 'all' }]) {
      const result = ok(doc, 'detach_array_instances', params);
      expect(result.affected).toHaveLength(3);
      expect(result.document.instanceArrays).toBeUndefined();
      expect(result.summary).toContain('was removed');
    }
    const partial = apply(doc, 'detach_array_instances', { arrayId, members: [0] });
    const rest = ok(partial, 'detach_array_instances', { arrayId });
    expect(rest.affected).toHaveLength(2);
    expect(rest.document.instanceArrays).toBeUndefined();
  });

  it('refuses unknown arrays, empty lists, absent members and over-large requests as a no-op', () => {
    const { doc, arrayId } = arrayDoc();
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId: 'nope' }), doc, "no instance array 'nope'");
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [] }), doc, 'members is empty');
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [9] }), doc, 'no present member');
    expectNoOp(execute(doc, 'detach_array_instances', { arrayId, members: [-1] }), doc);
    const big = arrayDoc([101, 101, 1]);
    expectNoOp(execute(big.doc, 'detach_array_instances', { arrayId: big.arrayId }), big.doc, 'MAX_BATCH_IDS');
    const broken = { ...doc, instanceArrays: { [arrayId]: { ...arrayOf(doc, arrayId), transforms: 'AAAA' } } } as CadDocument;
    expectNoOp(execute(broken, 'detach_array_instances', { arrayId }), broken, 'not decodable');
    const partial = execute(doc, 'detach_array_instances', { arrayId, members: [0, 9] });
    expect(partial.affected).toHaveLength(2);
    expect(partial.summary).toContain('Skipped out of range or already removed: [9]');
    const gone = apply(doc, 'detach_array_instances', { arrayId, members: [0] });
    expectNoOp(execute(gone, 'detach_array_instances', { arrayId, members: [0] }), gone, 'no present member');
  });
});

describe('references to detached and deleted members', () => {
  function reviewed(): { doc: CadDocument; arrayId: string } {
    const { doc: base, arrayId } = arrayDoc();
    let doc = apply(base, 'set_selection', { ids: [ref(arrayId, 0), ref(arrayId, 1), ref(arrayId, 3)] });
    doc = apply(doc, 'save_viewpoint', {
      name: 'v',
      camera: CAMERA,
      selection: [ref(arrayId, 1), ref(arrayId, 2)],
      visibility: { defaultVisible: true, exceptions: [ref(arrayId, 3), ref(arrayId, 0)] },
    });
    doc = apply(doc, 'create_review_issue', { title: 't' });
    const [issueId] = Object.keys(doc.review?.issues ?? {}) as [string];
    const issue = doc.review?.issues[issueId] as ReviewIssue;
    const clashKey = `clash:${[ref(arrayId, 3), 'wall-1'].sort().join(',')}|hard`;
    const review = {
      ...(doc.review as ReviewModel),
      issues: { [issueId]: { ...issue, entityIds: [ref(arrayId, 0), ref(arrayId, 3)], clashKey } },
    };
    return { doc: { ...doc, review }, arrayId };
  }

  it('detach rewrites each ref of a detached member to its instance and leaves the others at their indices', () => {
    const { doc, arrayId } = reviewed();
    const result = ok(doc, 'detach_array_instances', { arrayId, members: [0, 3] });
    const [instance0, instance3] = result.affected.slice(0, 2) as [string, string];
    const next = result.document;
    expect(next.selection).toEqual([instance0, ref(arrayId, 1), instance3]);
    const viewpoint = Object.values(next.review?.viewpoints ?? {})[0];
    expect(viewpoint?.selection).toEqual([ref(arrayId, 1), ref(arrayId, 2)]);
    expect(viewpoint?.visibility?.exceptions).toEqual([instance3, instance0]);
    const issue = Object.values(next.review?.issues ?? {})[0];
    expect(issue?.entityIds).toEqual([instance0, instance3]);
    expect(issue?.clashKey).toBe(`clash:${[instance3, 'wall-1'].sort().join(',')}|hard`);
    expect(deserializeDocument(serializeDocument(next)).selection).toEqual(next.selection);
  });

  it('delete drops the refs of a removed member (selection, viewpoint, issue) and its clashKey; other refs and keys are kept', () => {
    const { doc, arrayId } = reviewed();
    const next = apply(doc, 'delete_entities', { ids: [ref(arrayId, 0), ref(arrayId, 3)] });
    expect(next.selection).toEqual([ref(arrayId, 1)]);
    const viewpoint = Object.values(next.review?.viewpoints ?? {})[0];
    expect(viewpoint?.selection).toEqual([ref(arrayId, 1), ref(arrayId, 2)]);
    expect(viewpoint?.visibility?.exceptions).toEqual([]);
    const issue = Object.values(next.review?.issues ?? {})[0];
    expect(issue?.entityIds).toEqual([]);
    expect(issue?.clashKey).toBeUndefined();
    const other = apply(doc, 'delete_entities', { ids: [ref(arrayId, 2)] });
    expect(Object.values(other.review?.issues ?? {})[0]?.clashKey).toContain(ref(arrayId, 3));
    expect(Object.values(other.review?.issues ?? {})[0]?.entityIds).toEqual([ref(arrayId, 0), ref(arrayId, 3)]);
  });

  it('a clashKey that is not a clash key, or has another shape, is left alone', () => {
    const { doc, arrayId } = reviewed();
    const [issueId] = Object.keys(doc.review?.issues ?? {}) as [string];
    const issue = doc.review?.issues[issueId] as ReviewIssue;
    for (const clashKey of ['custom-key', 'clash:a,b,c|hard', 'clash:onlyone']) {
      const patched = { ...doc, review: { ...(doc.review as ReviewModel), issues: { [issueId]: { ...issue, clashKey } } } };
      expect(Object.values(apply(patched, 'delete_entities', { ids: [ref(arrayId, 3)] }).review?.issues ?? {})[0]?.clashKey).toBe(clashKey);
    }
  });
});

describe('an array with omitted rows in a document', () => {
  it('survives save / load; load refuses a hostile omitted list and a stale selection ref', () => {
    const { doc, arrayId } = arrayDoc();
    const next = apply(doc, 'delete_entities', { ids: [ref(arrayId, 1)] });
    const back = deserializeDocument(serializeDocument(next));
    expect(arrayOf(back, arrayId).omitted).toEqual([1]);
    expect(serializeDocument(back)).toBe(serializeDocument(next));
    const tampered = (omitted: unknown, selection: string[] = []): string => {
      const parsed = JSON.parse(serializeDocument(next)) as { document: Record<string, unknown> };
      const slice = parsed.document['instanceArrays'] as Record<string, Record<string, unknown>>;
      (slice[arrayId] as Record<string, unknown>)['omitted'] = omitted;
      parsed.document['selection'] = selection;
      return JSON.stringify(parsed);
    };
    for (const hostile of ['1', [2, 1], [1, 1], [-1], [4], [1.5], ['1'], [0, 1, 2, 3], null, {}])
      expect(() => deserializeDocument(tampered(hostile)), JSON.stringify(hostile)).toThrow(/omitted/);
    expect(() => deserializeDocument(tampered([1], [ref(arrayId, 1)]))).toThrow();
    expect(deserializeDocument(tampered([1], [ref(arrayId, 2)])).selection).toEqual([ref(arrayId, 2)]);
    expect(deserializeDocument(tampered([0, 1, 2]))).toBeDefined();
  });

  it('set_selection and the selectable test refuse an omitted member', () => {
    const { doc, arrayId } = arrayDoc();
    const next = apply(doc, 'delete_entities', { ids: [ref(arrayId, 1)] });
    expect(isSelectableRef(next, ref(arrayId, 1))).toBe(false);
    expect(isSelectableRef(next, ref(arrayId, 2))).toBe(true);
    const result = execute(next, 'set_selection', { ids: [ref(arrayId, 1), ref(arrayId, 2)] });
    expect(result.document.selection).toEqual([ref(arrayId, 2)]);
    expect(result.summary).toContain(ref(arrayId, 1));
  });
});

describe('every reader skips omitted members', () => {
  const deleted = (): { doc: CadDocument; next: CadDocument; arrayId: string } => {
    const { doc, arrayId } = arrayDoc();
    return { doc, arrayId, next: apply(doc, 'delete_entities', { ids: [ref(arrayId, 1)] }) };
  };

  it('planScene, member bounds, scene bounds and bill_of_materials', () => {
    const { doc, next, arrayId } = deleted();
    const ids = planScene(next).instances.map((instance) => instance.id);
    expect(ids).not.toContain(ref(arrayId, 1));
    expect(ids).toContain(ref(arrayId, 2));
    expect(planScene(next).instances).toHaveLength(planScene(doc).instances.length - 1);
    expect(planScene(next).prototypeCounts.reduce((a, b) => a + b, 0)).toBe(planScene(doc).prototypeCounts.reduce((a, b) => a + b, 0) - 1);
    const seen: number[] = [];
    const array = arrayOf(next, arrayId);
    eachMemberBounds(next, array, decodedTransforms(array) as Float64Array, (index) => seen.push(index));
    expect(seen).toEqual([0, 2, 3]);
    expect(memberAsInstance(array, 1)).toBeNull();
    const last = apply(doc, 'delete_entities', { ids: [ref(arrayId, 3)] });
    expect((instanceArraysBounds(last)?.max[0] ?? 0) < (instanceArraysBounds(doc)?.max[0] ?? 0)).toBe(true);
    expect((ok(next, 'bill_of_materials', {}).data as { totalInstances: number }).totalInstances).toBe(4);
    expect((ok(doc, 'bill_of_materials', {}).data as { totalInstances: number }).totalInstances).toBe(5);
  });

  it('a deleted FIRST member keeps the prototype: bill_of_materials, planScene and exports still read the array', () => {
    const { doc, arrayId } = arrayDoc();
    const next = apply(doc, 'delete_entities', { ids: [ref(arrayId, 0)] });
    expect((ok(next, 'bill_of_materials', {}).data as { totalInstances: number }).totalInstances).toBe(4);
    expect(planScene(next).instances.map((instance) => instance.id)).toContain(ref(arrayId, 1));
    expect(ok(next, 'export_gltf', {}).summary).toContain('3 members');
  });

  it('exports write only the present members', () => {
    const { doc, next } = deleted();
    for (const [name, params, whole, after] of [
      ['export_gltf', {}, '4 members', '3 members'],
      ['export_gltf', { instancing: 'expand' }, '4 members', '3 members'],
      ['export_obj', {}, '4 members', '3 members'],
      ['export_stl', {}, '4 members', '3 members'],
      ['export_code', { language: 'cadquery' }, '4 members', '3 members'],
    ] as const) {
      expect(ok(doc, name, params).summary, name).toContain(whole);
      expect(ok(next, name, params).summary, name).toContain(after);
    }
    expect((ok(doc, 'export_usd', {}).data as { instanceCount: number }).instanceCount).toBe(5);
    expect((ok(next, 'export_usd', {}).data as { instanceCount: number }).instanceCount).toBe(4);
    expect(ok(next, 'export_obj', { entityIds: [ref(Object.keys(next.instanceArrays ?? {})[0] as string, 1)] }).summary).not.toContain(
      '1 member',
    );
  });

  it('render_view, render_stats and viewpoint visibility count the present members', () => {
    const { doc, next, arrayId } = deleted();
    const entities = (d: CadDocument): number =>
      (ok(d, 'render_view', { view: 'top', mode: 'vector', width: 100, height: 100 }).data as { entityCount: number }).entityCount;
    expect([entities(doc), entities(next)]).toEqual([5, 4]);
    expect(ok(next, 'render_stats', { width: 100, height: 100 }).summary).toContain('4 instance(s)');
    const camera = { projection: 'orthographic', eye: [15, -60, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 100 };
    const saved = apply(next, 'save_viewpoint', { name: 'v', camera, visibility: { defaultVisible: true, exceptions: [ref(arrayId, 2)] } });
    const viewpointId = Object.keys(saved.review?.viewpoints ?? {})[0] as string;
    const listed = ok(saved, 'visible_entity_ids', { viewpointId }).data as { visibleEntityCount: number; entityCount: number };
    expect([listed.entityCount, listed.visibleEntityCount]).toEqual([4, 3]);
  });
});

describe('delete_entities / move_entities with member refs', () => {
  it('delete tombstones the member, keeps the other indices, clears it from the selection and keeps real entities', () => {
    const { doc: base, arrayId } = arrayDoc();
    const boxId = base.order[0] as string;
    const doc = apply(base, 'set_selection', { ids: [ref(arrayId, 1), ref(arrayId, 3)] });
    expectPure(doc, () => execute(doc, 'delete_entities', { ids: [ref(arrayId, 1), ref(arrayId, 99)] }));
    const result = ok(doc, 'delete_entities', { ids: [ref(arrayId, 1), ref(arrayId, 99), boxId] });
    expect(arrayOf(result.document, arrayId).omitted).toEqual([1]);
    expect(arrayOf(result.document, arrayId).transforms).toBe(arrayOf(doc, arrayId).transforms);
    expect(liveRows(result.document, arrayId).map(([, x]) => x)).toEqual([0, 20, 30]);
    expect(result.document.selection).toEqual([ref(arrayId, 3)]);
    expect(result.document.entities[boxId]).toBeUndefined();
    expect(result.affected).toEqual([boxId, arrayId]);
    expect(result.summary).toContain(`array member [${ref(arrayId, 1)}]`);
    expect(result.summary).toContain('Skipped missing');
    expectNoOp(execute(result.document, 'delete_entities', { ids: [ref(arrayId, 1)] }), result.document, 'no listed entity exists');
  });

  it('delete of every member removes the array; only unknown members is a no-op', () => {
    const { doc, arrayId } = arrayDoc([2, 1, 1]);
    const result = ok(doc, 'delete_entities', { ids: [ref(arrayId, 0), ref(arrayId, 1)] });
    expect(result.document.instanceArrays).toBeUndefined();
    expect(result.document.entities).toEqual(doc.entities);
    expectNoOp(execute(doc, 'delete_entities', { ids: [ref(arrayId, 5), 'ghost#0'] }), doc, 'no listed entity exists');
  });

  it('move detaches the member into an instance, moves it and the selection follows it; the rest of the array stays put', () => {
    const { doc: base, arrayId } = arrayDoc();
    const doc = apply(base, 'set_selection', { ids: [ref(arrayId, 2)] });
    const result = ok(doc, 'move_entities', { ids: [ref(arrayId, 2)], delta: [0, 5, 7] });
    expect(result.affected).toHaveLength(1);
    const moved = result.document.entities[result.affected[0] as string] as InstanceEntity;
    expect(moved.kind).toBe('instance');
    expect(moved.position).toEqual([20, 5, 7]);
    expect(result.document.selection).toEqual([moved.id]);
    expect(arrayOf(result.document, arrayId).omitted).toEqual([2]);
    expect(result.summary).toContain('detach_array_instances');
    expectNoOp(execute(doc, 'move_entities', { ids: [ref(arrayId, 9)], delta: [1, 0, 0] }), doc);
    const again = ok(result.document, 'move_entities', { ids: result.document.selection, delta: [1, 0, 0] });
    expect(again.document.entities[moved.id]?.position[0]).toBe(21);
  });

  it('duplicate_entities still treats member refs as missing', () => {
    const { doc, arrayId } = arrayDoc();
    expectNoOp(execute(doc, 'duplicate_entities', { ids: [ref(arrayId, 0)] }), doc, 'no listed entity exists');
  });
});

describe('feature history over member refs (L8)', () => {
  it('detach -> move -> delete on members replays to the same ids and the same omitted sets', () => {
    const { doc: base, arrayId } = arrayDoc([6, 1, 1]);
    let doc = apply(base, 'detach_array_instances', { arrayId, members: [1] });
    doc = apply(doc, 'move_entities', { ids: [ref(arrayId, 3)], delta: [0, 4, 0] });
    doc = apply(doc, 'delete_entities', { ids: [ref(arrayId, 5), ref(arrayId, 0)] });
    expect(arrayOf(doc, arrayId).omitted).toEqual([0, 1, 3, 5]);
    const replayed = ok(doc, 'replay_history', {}).document;
    expect(Object.keys(replayed.entities).sort()).toEqual(Object.keys(doc.entities).sort());
    expect(replayed.order).toEqual(doc.order);
    expect(arrayOf(replayed, arrayId).omitted).toEqual([0, 1, 3, 5]);
    expect(arrayOf(replayed, arrayId).transforms).toBe(arrayOf(doc, arrayId).transforms);
    for (const id of Object.keys(doc.entities)) expect(replayed.entities[id]?.position).toEqual(doc.entities[id]?.position);
  });

  it('suppressing an earlier delete brings the row back and a later step still addresses the right member', () => {
    const { doc: base, arrayId } = arrayDoc([6, 1, 1]);
    let doc = apply(base, 'delete_entities', { ids: [ref(arrayId, 0)] });
    doc = apply(doc, 'save_viewpoint', { name: 'v', camera: CAMERA, selection: [ref(arrayId, 4)] });
    doc = apply(doc, 'delete_entities', { ids: [ref(arrayId, 2)] });
    const deleteStep = doc.featureHistory?.find((step) => step.name === 'delete_entities')?.id as string;
    const suppressed = ok(doc, 'set_step_suppressed', { stepId: deleteStep, suppressed: true }).document;
    expect(arrayOf(suppressed, arrayId).omitted).toEqual([2]);
    expect(isSelectableRef(suppressed, ref(arrayId, 0))).toBe(true);
    expect(Object.values(suppressed.review?.viewpoints ?? {})[0]?.selection).toEqual([ref(arrayId, 4)]);
    expect(memberAsInstance(arrayOf(suppressed, arrayId), 4)?.position[0]).toBe(40);
  });
});

describe('create_clash_issues re-run after a lower member is removed', () => {
  /** Three 500 blocks in a row; member 1 sits in a wall at x = 0. The member clash has no issue yet: opening one needs part geometry, which a member lacks (skipped). */
  function wallClash(): { doc: CadDocument; arrayId: string; key: string } {
    let doc = apply(createEmptyDocument(), 'add_box', { size: [500, 500, 500], anchor: 'center' });
    doc = apply(doc, 'create_component', { name: 'Block', entityIds: doc.order, componentId: 'block' });
    doc = apply(doc, 'add_instance_array', { componentId: 'block', counts: [3, 1, 1], step: [1000, 0, 0], origin: [-1000, 2000, 1500] });
    doc = apply(doc, 'add_level', { name: 'Ground', height: 3000 });
    doc = apply(doc, 'draw_walls', {
      points: [
        [0, 0],
        [0, 4000],
      ],
      levelId: 'level-1',
      thickness: 200,
    });
    const arrayId = Object.keys(doc.instanceArrays ?? {})[0] as string;
    const found = (execute(doc, 'check_clashes', { tolerance: 0 }).data as { clashes: Array<{ a: string; b: string; kind: string }> })
      .clashes;
    expect(found).toHaveLength(1);
    const [clash] = found as [{ a: string; b: string; kind: string }];
    const key = `clash:${[clash.a, clash.b].sort().join(',')}|${clash.kind}`;
    expect(key).toContain(ref(arrayId, 1));
    const seeded = apply(doc, 'create_review_issue', { title: 'member in wall' });
    const [issueId] = Object.keys(seeded.review?.issues ?? {}) as [string];
    const issue = seeded.review?.issues[issueId] as ReviewIssue;
    const review = { ...(seeded.review as ReviewModel), issues: { [issueId]: { ...issue, type: 'Clash', clashKey: key } } };
    return { doc: { ...seeded, review }, arrayId, key };
  }

  it.each([
    ['delete_entities', (arrayId: string) => ({ ids: [ref(arrayId, 0)] })],
    ['detach_array_instances', (arrayId: string) => ({ arrayId, members: [0] })],
  ])('after %s of member 0 the clash of member 1 still finds its issue: no duplicate', (name, params) => {
    const { doc, arrayId, key } = wallClash();
    const edited = apply(doc, name, params(arrayId));
    const rerun = ok(edited, 'create_clash_issues', { source: 'check_clashes' });
    expect(rerun.summary).toContain('0 issue(s) created');
    expect(rerun.data).toMatchObject({ created: 0, skipped: 0 });
    expect(Object.keys(rerun.document.review?.issues ?? {})).toHaveLength(1);
    expect(Object.values(rerun.document.review?.issues ?? {})[0]?.clashKey).toBe(key);
  });
});
