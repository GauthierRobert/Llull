/** VIS1 clash follow-ups: mesh narrow phase for members, `set_instance_array_host` exemption, clash issues with member sides. */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { componentTriangles } from '@core/geometry/componentTriangles';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { findClashes } from '@aec/industrial/clash/clash';
import { meshHitsBox, type Prototype } from '@aec/industrial/clash/clashNarrow';
import { apply, ok } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';

type Found = { a: string; b: string; kind: string; depth: number; fidelity?: string };

const clashesOf = (doc: CadDocument): Found[] => (execute(doc, 'check_clashes', { tolerance: 0 }).data as { clashes: Found[] }).clashes;
const arrayIds = (doc: CadDocument): string[] => Object.keys(doc.instanceArrays ?? {});

function component(doc: CadDocument, id: string, boxes: Array<{ size: number; at: [number, number, number] }>): CadDocument {
  let next = doc;
  const ids: string[] = [];
  for (const box of boxes) {
    next = apply(next, 'add_box', { size: [box.size, box.size, box.size], position: box.at, anchor: 'center' });
    ids.push(next.order[next.order.length - 1] as string);
  }
  return apply(next, 'create_component', { name: id, entityIds: ids, componentId: id });
}

/** `block` (500 cube), `corners` (two 100 cubes at opposite corners of a 1000 extent), `big` (1000 cube), `tiny` (100 cube). */
function library(): CadDocument {
  let doc = createEmptyDocument();
  doc = component(doc, 'block', [{ size: 500, at: [0, 0, 0] }]);
  doc = component(doc, 'corners', [
    { size: 100, at: [-450, -450, 0] },
    { size: 100, at: [450, 450, 0] },
  ]);
  doc = component(doc, 'big', [{ size: 1000, at: [0, 0, 0] }]);
  return component(doc, 'tiny', [{ size: 100, at: [0, 0, 0] }]);
}

const place = (doc: CadDocument, componentId: string, origin: [number, number, number], extra: Record<string, unknown> = {}): CadDocument =>
  apply(doc, 'add_instance_array', { componentId, counts: [1, 1, 1], step: [1, 0, 0], origin, ...extra });

function withWall(doc: CadDocument): CadDocument {
  let next = apply(doc, 'add_level', { name: 'Ground', height: 3000 });
  next = apply(next, 'draw_walls', {
    points: [
      [0, 0],
      [0, 4000],
    ],
    levelId: 'level-1',
    thickness: 200,
  });
  return next;
}

describe('check_clashes narrow phase for members', () => {
  it('confirms a hit on the prototype triangles (fidelity "mesh") and drops a hit in the empty corner of the extent box', () => {
    const hit = place(place(library(), 'corners', [0, 0, 0]), 'block', [-400, -400, 0]);
    const found = clashesOf(hit);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'hard', fidelity: 'mesh' });
    const miss = place(place(library(), 'corners', [0, 0, 0]), 'block', [400, -400, 0]);
    expect(clashesOf(miss)).toEqual([]);
    expect(findClashes(miss, null, 0, 0)).toEqual([]);
  });

  it('a body wholly inside a closed prototype still clashes (ray parity)', () => {
    const doc = place(place(library(), 'big', [0, 0, 0]), 'tiny', [0, 0, 0]);
    expect(clashesOf(doc)).toHaveLength(1);
    expect(clashesOf(doc)[0]?.fidelity).toBe('mesh');
  });

  it('a member whose cube only touches a wall does not clash although its extent box does; one that penetrates is confirmed by mesh', () => {
    const doc = withWall(place(library(), 'corners', [300, 2000, 1500]));
    expect(clashesOf(doc)).toEqual([]);
    const near = withWall(place(library(), 'corners', [350, 2000, 1500]));
    expect(clashesOf(near)[0]).toMatchObject({ fidelity: 'mesh' });
    const through = withWall(place(library(), 'corners', [-420, 2000, 1500]));
    expect(clashesOf(through)[0]).toMatchObject({ kind: 'hard', fidelity: 'mesh' });
  });

  it('keeps the box result with fidelity "box" when the component has no triangles (nested instance), and says so in the summary', () => {
    const nested = apply(library(), 'insert_instance', { componentId: 'block', position: [0, 0, 0] });
    const wrapped = apply(nested, 'create_component', {
      name: 'Wrap',
      entityIds: [nested.order[nested.order.length - 1]],
      componentId: 'wrap',
    });
    const both = place(place(wrapped, 'wrap', [0, 0, 0]), 'wrap', [100, 0, 0]);
    const result = execute(both, 'check_clashes', { tolerance: 0 });
    const found = (result.data as { clashes: Found[] }).clashes;
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((clash) => clash.fidelity === 'box')).toBe(true);
    expect(result.summary).toContain('box overlaps only');
  });

  it('componentTriangles refuses a missing component, a nested instance and a prototype over the triangle cap', () => {
    const doc = library();
    expect(componentTriangles(doc, 'nope', 100)).toBeNull();
    expect(componentTriangles(doc, 'block', 100)?.length).toBe(12 * 9);
    expect(componentTriangles(doc, 'block', 11)).toBeNull();
    const nested = apply(doc, 'insert_instance', { componentId: 'block', position: [0, 0, 0] });
    const wrapped = apply(nested, 'create_component', {
      name: 'Wrap',
      entityIds: [nested.order[nested.order.length - 1]],
      componentId: 'wrap',
    });
    expect(componentTriangles(wrapped, 'wrap', 100)).toBeNull();
  });

  it('meshHitsBox returns null once the triangle budget is spent', () => {
    const triangles = componentTriangles(library(), 'block', 100) as Float64Array;
    const prototype: Prototype = { triangles, scale: [1, 1, 1] };
    const placement = {
      origin: [0, 0, 0] as [number, number, number],
      axes: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as [[number, number, number], [number, number, number], [number, number, number]],
    };
    const box = { center: [0, 0, 0] as [number, number, number], axes: placement.axes, half: [10, 10, 10] as [number, number, number] };
    expect(meshHitsBox(prototype, placement, box, 0, { remaining: 5 })).toBeNull();
    expect(meshHitsBox(prototype, placement, box, 0, { remaining: 100 })).toBe(true);
    expect(meshHitsBox(prototype, placement, { ...box, center: [2000, 0, 0] }, 0, { remaining: 100 })).toBe(false);
  });
});

describe('set_instance_array_host and the host exemption', () => {
  const plate = (): CadDocument => place(place(library(), 'big', [0, 0, 0]), 'tiny', [100, 0, 0]);

  it('sets, replaces and clears connectedTo, lists unresolved ids and is pure', () => {
    const doc = plate();
    const [plateArray, bolts] = arrayIds(doc) as [string, string];
    const set = ok(doc, 'set_instance_array_host', { arrayId: bolts, hostIds: [plateArray, 'run-9/pipe-1', plateArray] });
    expect(set.affected).toEqual([bolts]);
    expect(set.document.instanceArrays?.[bolts]?.connectedTo).toEqual([plateArray, 'run-9/pipe-1']);
    expect(set.summary).toContain('run-9/pipe-1');
    expect(set.summary).toContain('Not found');
    expectPure(doc, () => execute(doc, 'set_instance_array_host', { arrayId: bolts, hostIds: [plateArray] }));
    const cleared = ok(set.document, 'set_instance_array_host', { arrayId: bolts, hostIds: [] });
    expect(cleared.document.instanceArrays?.[bolts]).not.toHaveProperty('connectedTo');
  });

  it('refuses an unknown array, too many hosts and an over-long id without changing the document', () => {
    const doc = plate();
    const [, bolts] = arrayIds(doc) as [string, string];
    for (const params of [
      { arrayId: 'nope', hostIds: ['a'] },
      { arrayId: bolts, hostIds: Array.from({ length: 65 }, (_, k) => `h${k}`) },
      { arrayId: bolts, hostIds: ['x'.repeat(300)] },
      { arrayId: bolts, hostIds: [''] },
    ]) {
      const result = execute(doc, 'set_instance_array_host', params);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
      expect(result.summary).toContain('no-op');
    }
  });

  it('skips member x host clashes and counts them; undeclared pairs still clash; the declaration survives save and load', () => {
    const doc = plate();
    const [plateArray, bolts] = arrayIds(doc) as [string, string];
    expect(clashesOf(doc)).toHaveLength(1);
    const fastened = apply(doc, 'set_instance_array_host', { arrayId: bolts, hostIds: [plateArray] });
    const result = execute(fastened, 'check_clashes', { tolerance: 0 });
    expect((result.data as { clashes: Found[]; connectedSkipped: number }).clashes).toEqual([]);
    expect((result.data as { connectedSkipped: number }).connectedSkipped).toBe(1);
    expect(result.summary).toContain('skipped');
    const other = apply(fastened, 'set_instance_array_host', { arrayId: bolts, hostIds: ['elsewhere'] });
    expect(clashesOf(other)).toHaveLength(1);
    const reverse = apply(doc, 'set_instance_array_host', { arrayId: plateArray, hostIds: [`${bolts}#0`] });
    expect(clashesOf(reverse)).toEqual([]);
    const loaded = deserializeDocument(serializeDocument(fastened));
    expect(loaded.instanceArrays?.[bolts]?.connectedTo).toEqual([plateArray]);
  });

  it('a bolt array declared on a wall element does not clash with that wall', () => {
    const doc = withWall(place(library(), 'block', [0, 2000, 1500]));
    const [arrayId] = arrayIds(doc) as [string];
    const wallId = Object.keys(getBuilding(doc).elements).find((id) => id.startsWith('wall')) as string;
    expect(clashesOf(doc)).toHaveLength(1);
    const fastened = apply(doc, 'set_instance_array_host', { arrayId, hostIds: [wallId] });
    expect(clashesOf(fastened)).toEqual([]);
  });
});

describe('create_clash_issues with a member side', () => {
  const crossing = (): CadDocument => withWall(place(library(), 'block', [0, 2000, 1500]));
  const create = (doc: CadDocument): ReturnType<typeof execute> =>
    execute(doc, 'create_clash_issues', { source: 'check_clashes' }, defaultContext());

  it('opens a framed issue whose refs and clashKey carry the member id, and a re-run is idempotent', () => {
    const doc = crossing();
    const [arrayId] = arrayIds(doc) as [string];
    const first = create(doc);
    expect(first.rejected, first.summary).toBeUndefined();
    expect(first.data).toMatchObject({ created: 1, skipped: 0 });
    const issue = Object.values(first.document.review?.issues ?? {})[0];
    expect(issue?.clashKey).toContain(`${arrayId}#0`);
    expect(issue?.entityIds).toContain(`${arrayId}#0`);
    const viewpoint = first.document.review?.viewpoints[issue?.viewpointIds[0] ?? ''];
    expect(viewpoint?.selection).toContain(`${arrayId}#0`);
    expect(viewpoint?.camera.projection).toBe('perspective');
    const again = create(first.document);
    expect(again.data).toMatchObject({ created: 0, unchanged: 1, skipped: 0 });
    expect(again.document).toBe(first.document);
    expect(Object.keys(again.document.review?.issues ?? {})).toHaveLength(1);
  });

  it('moving the member rewrites the issue key to the instance it became; a stale member side is skipped, not thrown', () => {
    const first = create(crossing()).document;
    const [arrayId] = arrayIds(first) as [string];
    const detached = apply(first, 'detach_array_instances', { arrayId });
    const issue = Object.values(detached.review?.issues ?? {})[0];
    expect(issue?.clashKey).not.toContain('#');
    const ghost = execute(
      { ...first, instanceArrays: {} },
      'create_clash_issues',
      { source: 'check_clashes', sourceParams: {} },
      defaultContext(),
    );
    expect(ghost.rejected).toBeUndefined();
  });
});
