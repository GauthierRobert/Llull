/** VIS1 clash follow-ups: mesh narrow phase for members, `set_instance_array_host` exemption, clash issues with member sides. */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { componentTriangles } from '@core/geometry/componentTriangles';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { memberClashes } from '@aec/industrial/clash/clashArrays';
import type { ExternalBody } from '@aec/industrial/clash/clashSources';
import { findClashes } from '@aec/industrial/clash/clash';
import type { OrientedBox } from '@aec/industrial/clash/clashBoxes';
import { meshHitsBox, type Placement, type Prototype } from '@aec/industrial/clash/clashNarrow';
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

  it('componentTriangles refuses a missing component, a nested instance, a sheet, a prototype over the cap, and one without solids; 2D children are skipped', () => {
    const doc = library();
    expect(componentTriangles(doc, 'nope', 100)).toBeNull();
    const block = componentTriangles(doc, 'block', 100);
    expect(block?.triangles.length).toBe(12 * 9);
    expect(block?.solidEnds).toEqual([12]);
    expect(componentTriangles(doc, 'block', 11)).toBeNull();
    expect(componentTriangles(doc, 'corners', 100)?.solidEnds).toEqual([12, 24]);
    const nested = apply(doc, 'insert_instance', { componentId: 'block', position: [0, 0, 0] });
    const wrapped = apply(nested, 'create_component', {
      name: 'Wrap',
      entityIds: [nested.order[nested.order.length - 1]],
      componentId: 'wrap',
    });
    expect(componentTriangles(wrapped, 'wrap', 100)).toBeNull();
    const block0 = doc.components['block'] as NonNullable<CadDocument['components'][string]>;
    const withChild = (child: object): CadDocument => ({
      ...doc,
      components: {
        ...doc.components,
        sheet: {
          ...block0,
          order: [...block0.order, 'extra'],
          entities: { ...block0.entities, extra: { id: 'extra', ...child } as never },
        },
      },
    });
    expect(componentTriangles(withChild({ kind: 'nurbs_surface' }), 'sheet', 100)).toBeNull();
    const flat = apply(createEmptyDocument(), 'draw_rectangle', { width: 10, height: 10 });
    const flatComponent = apply(flat, 'create_component', { name: 'Flat', entityIds: [flat.order[0]], componentId: 'flat' });
    expect(componentTriangles(flatComponent, 'flat', 100)).toBeNull();
    const mixed = withChild({ kind: 'rectangle', width: 1, height: 1, position: [0, 0, 0], rotation: [0, 0, 0] });
    expect(componentTriangles(mixed, 'sheet', 100)?.solidEnds).toEqual([12]);
    const bigMesh = withChild({ kind: 'mesh', mesh: { positions: [], indices: new Array(3 * 500).fill(0) } });
    expect(componentTriangles(bigMesh, 'sheet', 100)).toBeNull();
  });

  const identity: Placement = {
    origin: [0, 0, 0],
    axes: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  };
  const boxAt = (center: [number, number, number], half: number): OrientedBox => ({
    center,
    axes: identity.axes,
    half: [half, half, half],
  });

  it('meshHitsBox returns null once the triangle budget is spent', () => {
    const mesh = componentTriangles(library(), 'block', 100) as NonNullable<ReturnType<typeof componentTriangles>>;
    const prototype: Prototype = { ...mesh, scale: [1, 1, 1] };
    const box = boxAt([0, 0, 0], 10);
    expect(meshHitsBox(prototype, identity, box, 0, { remaining: 5 })).toBeNull();
    expect(meshHitsBox(prototype, identity, box, 0, { remaining: 100 })).toBe(true);
    expect(meshHitsBox(prototype, identity, boxAt([2000, 0, 0], 10), 0, { remaining: 100 })).toBe(false);
  });

  it('a body in the overlap of two child solids is inside both: the parity is taken per solid', () => {
    const doc = component(createEmptyDocument(), 'pair', [
      { size: 20, at: [0, 0, 0] },
      { size: 20, at: [5, 5, 5] },
    ]);
    const mesh = componentTriangles(doc, 'pair', 100) as NonNullable<ReturnType<typeof componentTriangles>>;
    const prototype: Prototype = { ...mesh, scale: [1, 1, 1] };
    expect(meshHitsBox(prototype, identity, boxAt([2, 2, 2], 1), 0, { remaining: 1000 })).toBe(true);
    expect(meshHitsBox(prototype, identity, boxAt([12, 12, 12], 1), 0, { remaining: 1000 })).toBe(true);
    expect(meshHitsBox(prototype, identity, boxAt([30, 2, 2], 1), 0, { remaining: 1000 })).toBe(false);
  });

  it('a triangle separated from the box only by an edge x edge axis misses; a degenerate triangle never throws', () => {
    const tri = (v: number[]): Prototype => ({ triangles: Float64Array.from(v), solidEnds: [1], scale: [1, 1, 1] });
    const box = boxAt([0, 0, 0], 1);
    expect(meshHitsBox(tri([-1, -2.5, 3, -2.5, 1.5, 1.5, -0.5, -2, 0]), identity, box, 0, { remaining: 10 })).toBe(false);
    expect(meshHitsBox(tri([5, 5, 5, 5, 5, 5, 5, 5, 5]), identity, box, 0, { remaining: 10 })).toBe(false);
    expect(meshHitsBox(tri([0, 0, 0, 3, 0, 0, 6, 0, 0]), identity, box, 0, { remaining: 10 })).toBe(true);
  });

  it('fuzz: a random triangle with a sample point strictly inside the box is never reported apart', () => {
    let seed = 20260101;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const box = boxAt([0, 0, 0], 1);
    let referenceHits = 0;
    for (let n = 0; n < 3000; n++) {
      const v = Array.from({ length: 9 }, () => next() * 6 - 3);
      let inside = false;
      for (let i = 0; i <= 24 && !inside; i++)
        for (let j = 0; i + j <= 24 && !inside; j++) {
          const [a, b] = [i / 24, j / 24];
          inside = [0, 1, 2].every(
            (k) => Math.abs(a * (v[k] as number) + b * (v[3 + k] as number) + (1 - a - b) * (v[6 + k] as number)) < 0.98,
          );
        }
      const tri: Prototype = { triangles: Float64Array.from(v), solidEnds: [1], scale: [1, 1, 1] };
      if (inside) {
        referenceHits += 1;
        expect(meshHitsBox(tri, identity, box, 0, { remaining: 10 }), `triangle ${v.join(',')}`).toBe(true);
      }
    }
    expect(referenceHits).toBeGreaterThan(200);
  });

  it('a rotated, non-uniformly scaled array with an offset child: one member hit and one near miss against a wall', () => {
    let doc = component(createEmptyDocument(), 'pair', [
      { size: 100, at: [300, 0, 0] },
      { size: 100, at: [-300, 0, 0] },
    ]);
    doc = withWall(doc);
    const spec = { rotation: [0, 0, Math.PI / 4], scale: [2, 1, 0.5] };
    const hit = clashesOf(place(doc, 'pair', [-230, 2000, 1500], spec));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ kind: 'hard', fidelity: 'mesh' });
    const missed = place(doc, 'pair', [-200, 2000, 1500], spec);
    expect(clashesOf(missed)).toEqual([]);
    expect(findClashes(missed, null, 0, 0)).toEqual([]);
    expect(findClashes(missed, null, 0, Infinity)).toEqual([]);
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

describe('host exemption against plant bodies and mixed fidelity', () => {
  const pipePart = (id: string, group: string): ExternalBody => ({
    id,
    kind: 'solid',
    group,
    connectedTo: [],
    box: {
      center: [0, 0, 0],
      axes: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      half: [100, 100, 100],
    },
  });

  it('a bolt array on run "run-4" skips the pipe part "run-4/pipe-2"; an undeclared run, or an omitted member as host, still clashes', () => {
    const doc = place(library(), 'tiny', [0, 0, 0]);
    const [arrayId] = arrayIds(doc) as [string];
    const body = pipePart('run-4/pipe-2', 'run-4');
    const host = (hostIds: string[]): CadDocument => apply(doc, 'set_instance_array_host', { arrayId, hostIds });
    const run = (d: CadDocument): { clashes: ReturnType<typeof memberClashes>; skipped: number } => {
      const stats = { connectedSkipped: 0 };
      return { clashes: memberClashes(d, null, [], [body], 0, undefined, undefined, stats), skipped: stats.connectedSkipped };
    };
    expect(run(doc).clashes).toHaveLength(1);
    for (const hostIds of [['run-4'], ['run-4/pipe-2']]) expect(run(host(hostIds))).toMatchObject({ clashes: [], skipped: 1 });
    expect(run(host(['run-5'])).clashes).toHaveLength(1);
  });

  it('a member with a mesh against a member without one is reported with fidelity "box"', () => {
    const nested = apply(library(), 'insert_instance', { componentId: 'block', position: [0, 0, 0] });
    const wrapped = apply(nested, 'create_component', {
      name: 'Wrap',
      entityIds: [nested.order[nested.order.length - 1]],
      componentId: 'wrap',
    });
    const found = clashesOf(place(place(wrapped, 'block', [0, 0, 0]), 'wrap', [100, 0, 0]));
    expect(found).toHaveLength(1);
    expect(found[0]?.fidelity).toBe('box');
  });

  it('set_instance_array_host does not resolve an omitted or out-of-range member ref', () => {
    const doc = place(library(), 'block', [0, 0, 0], { counts: [2, 1, 1], step: [1000, 0, 0] });
    const [arrayId] = arrayIds(doc) as [string];
    const removed = apply(doc, 'delete_entities', { ids: [`${arrayId}#1`] });
    const set = ok(removed, 'set_instance_array_host', { arrayId, hostIds: [`${arrayId}#0`, `${arrayId}#1`, `${arrayId}#9`] });
    expect(set.summary).toContain(`${arrayId}#1, ${arrayId}#9`);
    expect(set.summary).not.toMatch(new RegExp(`Not found[^.]*${arrayId}#0`));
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
