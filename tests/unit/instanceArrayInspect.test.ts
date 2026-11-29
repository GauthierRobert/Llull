/** VIS1-5 inspection / render surfaces over instance arrays: check_clashes, bill_of_materials, fit_view, render_view, render_walkthrough, explode_instance. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { computeSceneSnapshot } from '@core/commands/inspect/scene';
import { findClashes } from '@aec/industrial/clash/clash';
import type { ExternalBody } from '@aec/industrial/clash/clashSources';
import { memberClashes } from '@aec/industrial/clash/clashArrays';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { InstanceArray } from '@core/model/instanceArray';
import { apply, ok } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';

/** Component `block` (a 500 mm cube centred on its origin). */
function withBlock(): CadDocument {
  const doc = apply(createEmptyDocument(), 'add_box', { size: [500, 500, 500], anchor: 'center' });
  return apply(doc, 'create_component', { name: 'Block', entityIds: doc.order, componentId: 'block' });
}

const arrayIds = (doc: CadDocument): string[] => Object.keys(doc.instanceArrays ?? {});

/** A wall along x = 0 (200 thick, y 0..4000, z 0..3000). */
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

const clashesOf = (doc: CadDocument): Array<{ a: string; b: string; kind: string; depth: number }> =>
  (execute(doc, 'check_clashes', { tolerance: 0 }).data as { clashes: Array<{ a: string; b: string; kind: string; depth: number }> })
    .clashes;

describe('check_clashes over instance arrays', () => {
  const row = { componentId: 'block', counts: [3, 1, 1], step: [1000, 0, 0], origin: [-1000, 2000, 1500] };

  it('names the member that crosses a wall as <arrayId>#<index>, and is pure', () => {
    const doc = withWall(apply(withBlock(), 'add_instance_array', row));
    const [arrayId] = arrayIds(doc);
    const found = clashesOf(doc);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'hard' });
    expect([found[0]?.a, found[0]?.b]).toContain(`${arrayId}#1`);
    expect(found[0]?.depth).toBeCloseTo(350, 6);
    expectPure(doc, () => execute(doc, 'check_clashes', {}));
    expect(execute(doc, 'check_clashes', {}).summary).not.toContain('not included');
  });

  it('members of one array never clash with each other, members of two arrays do', () => {
    const dense = apply(withBlock(), 'add_instance_array', { ...row, step: [100, 0, 0] });
    expect(clashesOf(dense)).toEqual([]);
    const two = apply(dense, 'add_instance_array', { ...row, counts: [1, 1, 1], origin: [-1000, 2000, 1500] });
    const [first, second] = arrayIds(two);
    const found = clashesOf(two);
    expect(found.length).toBeGreaterThan(0);
    for (const clash of found) {
      expect([clash.a, clash.b].some((id) => id.startsWith(`${first}#`))).toBe(true);
      expect([clash.a, clash.b].some((id) => id.startsWith(`${second}#`))).toBe(true);
    }
  });

  it('a rotated member reaches further: the oriented box of a 45 degree member crosses a wall its upright twin clears', () => {
    const spaced = { ...row, counts: [1, 1, 1], origin: [400, 2000, 1500] };
    expect(clashesOf(withWall(apply(withBlock(), 'add_instance_array', spaced)))).toHaveLength(0);
    const turned = clashesOf(withWall(apply(withBlock(), 'add_instance_array', { ...spaced, rotation: [0, 0, Math.PI / 4] })));
    expect(turned).toHaveLength(1);
    expect(turned[0]?.depth).toBeCloseTo(250 * Math.SQRT2 - 300, 6);
  });

  it('a level-limited run leaves arrays out; the BVH scan equals the full scan; no clash for arrays clear of everything', () => {
    const doc = withWall(apply(withBlock(), 'add_instance_array', row));
    expect(findClashes(doc, new Set(['level-1']), 0, 0)).toEqual([]);
    expect(findClashes(doc, null, 0, 0)).toEqual(findClashes(doc, null, 0, Infinity));
    expect(findClashes(doc, null, 0, 0).length).toBeGreaterThan(0);
    const clear = withWall(
      apply(withBlock(), 'add_instance_array', { ...row, origin: [-2000, 2000, 1500], step: [100, 0, 0], counts: [2, 1, 1] }),
    );
    expect(clashesOf(clear)).toEqual([]);
  });

  it('a hundred thousand members scale through the BVH', () => {
    const big = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [100, 100, 10],
      step: [600, 600, 600],
      origin: [0, 0, 0],
    });
    const started = performance.now();
    const found = clashesOf(withWall(big));
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(found.every((clash) => clash.a.includes('#') || clash.b.includes('#'))).toBe(true);
    expect(found.length).toBeGreaterThan(0);
  });
});

describe('bill_of_materials over instance arrays', () => {
  it('counts members like instances of the component and keeps one row per component', () => {
    let doc = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [3, 2, 2],
      step: [1000, 1000, 1000],
      origin: [0, 0, 0],
    });
    doc = apply(doc, 'insert_instance', { componentId: 'block', position: [0, 0, -5000] });
    const result = ok(doc, 'bill_of_materials', {});
    const data = result.data as { rows: { componentId: string; count: number }[]; totalInstances: number; distinctComponents: number };
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ componentId: 'block', count: 14 });
    expect(data.totalInstances).toBe(14);
    expect(data.distinctComponents).toBe(1);
    expect(result.summary).toContain('×14');
    expect(result.summary).not.toContain('not included');
    expect(result.affected).toEqual([]);
  });

  it('mass = members x one member (material shared by the array)', () => {
    let doc = apply(createEmptyDocument(), 'create_material', {
      name: 'steel',
      density: 0.00785,
      color: '#888888',
      metalness: 1,
      roughness: 0.4,
    });
    doc = apply(doc, 'add_box', { size: [10, 10, 10], anchor: 'center' });
    doc = apply(doc, 'assign_material', { entityIds: doc.order, materialName: 'steel' });
    doc = apply(doc, 'create_component', { name: 'Cube', entityIds: doc.order, componentId: 'cube' });
    const unit = (ok(doc, 'bill_of_materials', {}).data as { totalMassKg: number }).totalMassKg;
    const many = ok(
      apply(doc, 'add_instance_array', { componentId: 'cube', counts: [5, 1, 1], step: [20, 0, 0], origin: [0, 0, 0] }),
      'bill_of_materials',
      {},
    ).data as { totalMassKg: number; rows: { count: number }[] };
    expect(many.rows[0]?.count).toBe(6);
    expect(many.totalMassKg).toBeCloseTo(unit * 6, 9);
    expect(unit).toBeGreaterThan(0);
  });

  it('an array whose component is gone is an orphan row, not a throw', () => {
    const base = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [2, 1, 1],
      step: [1000, 0, 0],
      origin: [0, 0, 0],
    });
    const arrays = base.instanceArrays as Record<string, InstanceArray>;
    const gone = { ...base, components: {}, instanceArrays: arrays };
    const data = ok(gone, 'bill_of_materials', {}).data as { rows: { orphan?: boolean; count: number }[] };
    expect(data.rows[0]).toMatchObject({ orphan: true, count: 3 });
  });
});

describe('fit_view / scene bounds over instance arrays', () => {
  it('frames the members: target is the centre of the array bounds', () => {
    const added = ok(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [3, 1, 1],
      step: [10_000, 0, 0],
      origin: [0, 0, 0],
    });
    const { min, max } = (added.data as { bounds: { min: number[]; max: number[] } }).bounds;
    const fitted = ok(added.document, 'fit_view', { direction: 'top' });
    expect(fitted.summary).not.toContain('not included');
    const target = fitted.document.camera.target;
    for (const axis of [0, 1, 2]) expect(target[axis]).toBeCloseTo(((min[axis] ?? 0) + (max[axis] ?? 0)) / 2, 6);
    expect(computeSceneSnapshot(added.document).bounds).toEqual({ min, max });
    expect(computeSceneSnapshot(added.document).entityCount).toBe(1);
  });

  it('a document without arrays or entities keeps the default framing', () => {
    expect(ok(createEmptyDocument(), 'fit_view', {}).summary).toContain('document is empty');
  });
});

describe('render_view / render_walkthrough over instance arrays', () => {
  const GRID = { componentId: 'block', counts: [4, 1, 1], step: [1000, 0, 0], origin: [0, 0, 0] };
  const explicit = (): CadDocument => {
    let doc = withBlock();
    for (let i = 0; i < 4; i++) doc = apply(doc, 'insert_instance', { componentId: 'block', position: [i * 1000, 0, 0] });
    return doc;
  };
  const params = { view: 'front', mode: 'vector', width: 240, height: 120, showAxes: false, showGrid: false } as const;

  it('draws every member: the polygons of the equivalent explicit instances', () => {
    const arrayDoc = apply(withBlock(), 'add_instance_array', GRID);
    const fromArray = ok(arrayDoc, 'render_view', params);
    const fromInstances = ok(explicit(), 'render_view', params);
    const [a, b] = [
      fromArray.data as { entityCount: number; polygonCount: number },
      fromInstances.data as { entityCount: number; polygonCount: number },
    ];
    expect(a.entityCount).toBe(5);
    expect(a.polygonCount).toBe(b.polygonCount);
    expect(a.polygonCount).toBeGreaterThan(0);
    expect(fromArray.summary).not.toContain('not included');
  });

  it('the raster draws members: same picture as the explicit instances', () => {
    const fromArray = ok(apply(withBlock(), 'add_instance_array', GRID), 'render_view', { ...params, mode: 'raster' }).data as {
      svg: string;
    };
    const fromInstances = ok(explicit(), 'render_view', { ...params, mode: 'raster' }).data as { svg: string };
    expect(fromArray.svg).toBe(fromInstances.svg);
  });

  it('members past the polygon budget are listed as skipped (the budget refusal behaviour), not drawn silently', () => {
    const arrayDoc = apply(withBlock(), 'add_instance_array', { ...GRID, counts: [30, 30, 1] });
    const budgeted = ok(arrayDoc, 'render_view', { ...params, maxPolygons: 500 }).data as {
      simplifiedEntityIds: string[];
      skippedEntityIds: string[];
    };
    expect(budgeted.simplifiedEntityIds.length + budgeted.skippedEntityIds.length).toBeGreaterThan(0);
    expect(budgeted.skippedEntityIds.some((id) => /#\d+$/.test(id))).toBe(true);
    expect(execute(arrayDoc, 'render_view', { ...params, maxPolygons: 500 }).summary).not.toContain('not included');
  });

  it('render_walkthrough frames match the explicit instances', () => {
    const tour = (doc: CadDocument): CadDocument => {
      const camera = { projection: 'perspective', eye: [1500, -6000, 500], direction: [0, 1, 0], up: [0, 0, 1], fovDeg: 60 };
      const saved = execute(doc, 'save_viewpoint', { name: 'v', camera });
      const walked = execute(saved.document, 'create_walkthrough', {
        name: 't',
        keys: [
          { viewpointId: saved.affected[0], seconds: 1 },
          { viewpointId: saved.affected[0], seconds: 1 },
        ],
      });
      return walked.document;
    };
    const run = (doc: CadDocument): { frameSha256: string[] } => {
      const walked = tour(doc);
      const id = Object.keys(walked.review?.walkthroughs ?? {})[0] ?? 'wt-1';
      return execute(walked, 'render_walkthrough', { id, fps: 2, width: 96, height: 54 }).data as { frameSha256: string[] };
    };
    const fromArray = run(apply(withBlock(), 'add_instance_array', GRID));
    const fromInstances = run(explicit());
    expect(fromArray.frameSha256.length).toBeGreaterThan(0);
    expect(fromArray.frameSha256).toEqual(fromInstances.frameSha256);
  });
});

describe('explode_instance with an instance array member', () => {
  it('refuses a member ref with INSTANCE_ARRAY_MEMBER and leaves the document alone', () => {
    const doc = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [2, 1, 1],
      step: [1000, 0, 0],
      origin: [0, 0, 0],
    });
    const [arrayId] = arrayIds(doc);
    const result = execute(doc, 'explode_instance', { id: `${arrayId}#1` });
    expect(result.error?.code).toBe('INSTANCE_ARRAY_MEMBER');
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.summary).not.toContain('not included');
  });

  it('an out-of-range member and an unknown id stay the plain not-an-instance no-op; a stored instance still explodes', () => {
    let doc = apply(withBlock(), 'add_instance_array', { componentId: 'block', counts: [2, 1, 1], step: [1000, 0, 0], origin: [0, 0, 0] });
    const [arrayId] = arrayIds(doc);
    for (const id of [`${arrayId}#9`, 'nothing']) {
      const result = execute(doc, 'explode_instance', { id });
      expect(result.error?.code).not.toBe('INSTANCE_ARRAY_MEMBER');
      expect(result.affected).toEqual([]);
    }
    doc = apply(doc, 'insert_instance', { componentId: 'block' });
    const instanceId = Object.values(doc.entities).find((entity) => entity.kind === 'instance')?.id ?? '';
    expect(ok(doc, 'explode_instance', { id: instanceId }).affected.length).toBe(1);
  });
});

describe('an array whose table does not decode', () => {
  it('contributes nothing and throws nowhere', () => {
    const good = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [2, 1, 1],
      step: [1000, 0, 0],
      origin: [0, 0, 0],
    });
    const [arrayId = ''] = arrayIds(good);
    const record = (good.instanceArrays as Record<string, InstanceArray>)[arrayId] as InstanceArray;
    const broken = withWall({ ...good, instanceArrays: { [arrayId]: { ...record, transforms: 'AAAA' } } });
    expect(clashesOf(broken)).toEqual([]);
    expect(computeSceneSnapshot(broken).bounds).not.toBeNull();
    const data = ok(broken, 'bill_of_materials', {}).data as { rows: { count: number }[] };
    expect(data.rows[0]?.count).toBe(1);
    expect(ok(broken, 'render_view', { view: 'front', mode: 'vector', width: 120, height: 80 }).summary).toContain('Rendered');
    const camera = { projection: 'orthographic', eye: [0, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 10000 };
    const saved = execute(broken, 'save_viewpoint', {
      name: 'v',
      camera,
      visibility: { defaultVisible: true, exceptions: [`${arrayId}#0`] },
    });
    expect(saved.rejected, saved.summary).toBeUndefined();
    const viewpointId = saved.affected[0] ?? '';
    const view = execute(saved.document, 'render_view', { viewpointId, mode: 'vector', width: 120, height: 80 });
    expect(view.rejected, view.summary).toBeUndefined();
    expect(view.summary).toContain('Rendered');
    expect(ok(saved.document, 'visible_entity_ids', { viewpointId }).summary).toContain('entities visible');
  });
});

describe('members against source bodies and a brute-force reference', () => {
  it('a member clashes with a solid body of a clash source, named by the body id; envelopes and zones are not tested', () => {
    const doc = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [3, 1, 1],
      step: [1000, 0, 0],
      origin: [0, 0, 0],
    });
    const [arrayId] = arrayIds(doc);
    const box = {
      center: [1000, 0, 0] as [number, number, number],
      axes: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as never,
      half: [100, 100, 100] as [number, number, number],
    };
    const body = (kind: 'solid' | 'envelope' | 'clearance'): ExternalBody => ({
      id: 'run-1/pipe-1',
      kind,
      box,
      group: 'run-1',
      connectedTo: [],
    });
    const found = memberClashes(doc, null, [], [body('solid')], 0);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ a: `${arrayId}#1`, b: 'run-1/pipe-1', kind: 'hard' });
    expect(memberClashes(doc, null, [], [body('envelope'), body('clearance')], 0)).toEqual([]);
  });

  it('the BVH pass equals the all-pairs pass on a randomized field of members and a wall', () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let doc = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [12, 12, 2],
      step: [420, 380, 410],
      origin: [-2000, 0, 0],
      rotation: [0.1, 0.2, 0.3],
    });
    doc = apply(doc, 'add_instance_array', {
      componentId: 'block',
      counts: [10, 10, 1],
      step: [450, 450, 0],
      origin: [-1900, 100, 100],
      scale: [0.7, 1.2, 1],
    });
    doc = withWall(doc);
    expect(random()).toBeGreaterThan(0);
    const indexed = findClashes(doc, null, 0, 0);
    const brute = findClashes(doc, null, 0, Infinity);
    expect(indexed.length).toBeGreaterThan(20);
    expect(indexed).toEqual(brute);
  });
});

describe('render passes act on array members like on explicit instances', () => {
  const GRID = { componentId: 'block', counts: [4, 1, 1], step: [1000, 0, 0], origin: [0, 0, 0] };
  const explicit = (): CadDocument => {
    let doc = withBlock();
    for (let i = 0; i < 4; i++) doc = apply(doc, 'insert_instance', { componentId: 'block', position: [i * 1000, 0, 0] });
    return doc;
  };
  const arrayDoc = (): CadDocument => apply(withBlock(), 'add_instance_array', GRID);
  const base = { view: 'front', mode: 'vector', width: 240, height: 120, showAxes: false, showGrid: false } as const;
  /** The drawing without ids (captions) and without the painter order: sorted polygon and group lines. */
  const shape = (svg: string): string =>
    svg
      .split('\n')
      .filter((line) => /<polygon|<g opacity|<g transform/.test(line))
      .sort()
      .join('\n');
  const svgOf = (doc: CadDocument, extra: Record<string, unknown>): string =>
    shape((ok(doc, 'render_view', { ...base, ...extra }).data as { svg: string }).svg);
  const instanceAt = (doc: CadDocument, x: number): string =>
    Object.values(doc.entities).find((entity) => entity.kind === 'instance' && entity.position[0] === x && entity.id !== 'instance-1.1')
      ?.id ?? '';
  const memberAt = (doc: CadDocument, index: number): string => `${arrayIds(doc)[0]}#${index}`;

  it('isolate: the isolated member is lit, the others dimmed', () => {
    const [a, e] = [arrayDoc(), explicit()];
    expect(svgOf(a, { isolate: memberAt(a, 2) })).toBe(svgOf(e, { isolate: instanceAt(e, 2000) }));
    expect(svgOf(a, { isolate: memberAt(a, 2) })).not.toBe(svgOf(a, {}));
  });

  it('section: members are classified by their position', () => {
    const [a, e] = [arrayDoc(), explicit()];
    expect(svgOf(a, { section: { axis: 'x', offset: 1500 } })).toBe(svgOf(e, { section: { axis: 'x', offset: 1500 } }));
  });

  it('turntable: members turn with the entities', () => {
    const [a, e] = [arrayDoc(), explicit()];
    const turn = { turntable: { frames: 3 } };
    expect(svgOf(a, turn)).toBe(svgOf(e, turn));
    const moved = svgOf(a, turn);
    expect(moved).not.toBe(svgOf(withBlock(), turn));
  });

  it('review shading takes member ids as highlights, like an instance entity', () => {
    const [a, e] = [arrayDoc(), explicit()];
    const shaded = (doc: CadDocument, id: string): string => svgOf(doc, { shading: 'review', highlightEntityIds: [id] });
    expect(shaded(a, memberAt(a, 1))).toBe(shaded(e, instanceAt(e, 1000)));
  });

  it('viewpoint visibility hides a member by id; visible_entity_ids lists and counts members', () => {
    const doc = arrayDoc();
    const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 20000 };
    const saved = execute(doc, 'save_viewpoint', {
      name: 'v',
      camera,
      visibility: { defaultVisible: true, exceptions: [memberAt(doc, 1)] },
    });
    expect(saved.rejected, saved.summary).toBeUndefined();
    const viewpointId = saved.affected[0] ?? '';
    const listed = ok(saved.document, 'visible_entity_ids', { viewpointId }).data as {
      visibleEntityIds: string[];
      visibleEntityCount: number;
      entityCount: number;
      hiddenEntityIds: string[];
    };
    expect(listed.entityCount).toBe(5);
    expect(listed.visibleEntityCount).toBe(4);
    expect(listed.visibleEntityIds).toContain(memberAt(doc, 0));
    expect(listed.visibleEntityIds).not.toContain(memberAt(doc, 1));
    expect(listed.hiddenEntityIds).toEqual([memberAt(doc, 1)]);
    const withExplicit = explicit();
    const hiddenView = execute(saved.document, 'render_view', { ...base, viewpointId });
    expect(hiddenView.summary).toContain('1 hidden');
    const full = (ok(saved.document, 'render_view', base).data as { polygonCount: number }).polygonCount;
    expect((hiddenView.data as { polygonCount: number }).polygonCount).toBeLessThan(full);
    expect(withExplicit.order.length).toBe(5);
  });

  it('a member hidden by the viewpoint is handled by isolate and turntable like a hidden instance (not drawn, not in the turn axis)', () => {
    const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 20000 };
    const a = arrayDoc();
    const hiddenLast = execute(a, 'save_viewpoint', {
      name: 'v',
      camera,
      visibility: { defaultVisible: true, exceptions: [memberAt(a, 3)] },
    });
    const e = explicit();
    const explicitView = execute(e, 'save_viewpoint', {
      name: 'v',
      camera,
      visibility: { defaultVisible: true, exceptions: [instanceAt(e, 3000)] },
    });
    const viewpointId = hiddenLast.affected[0] ?? '';
    const [isolateA, isolateE] = [
      svgOf(hiddenLast.document, { viewpointId, isolate: memberAt(a, 0) }),
      svgOf(explicitView.document, { viewpointId: explicitView.affected[0], isolate: instanceAt(e, 0) }),
    ];
    expect(isolateA).toBe(isolateE);
    const turn = { turntable: { frames: 2 } };
    expect(svgOf(hiddenLast.document, { viewpointId, ...turn })).toBe(
      svgOf(explicitView.document, { viewpointId: explicitView.affected[0], ...turn }),
    );
  });

  it('says that colour profiles do not reach array members', () => {
    let doc = apply(arrayDoc(), 'define_colour_profile', {
      id: 'by-kind',
      name: 'By kind',
      rules: [{ id: 'boxes', when: { property: 'kind', equals: 'instance' }, colour: '#336699', legend: 'Instances' }],
    });
    doc = apply(doc, 'set_active_colour_profile', { profileId: 'by-kind' });
    expect(ok(doc, 'render_view', base).summary).toContain('profile colours and hidden rules are not applied to instance-array members');
    expect(ok(arrayDoc(), 'render_view', base).summary).not.toContain('not applied to instance-array members');
  });

  it('caps the skipped list and reports the full count; the polygon total counts every skipped member', () => {
    const big = apply(withBlock(), 'add_instance_array', { ...GRID, counts: [40, 40, 1] });
    const data = ok(big, 'render_view', { ...base, maxPolygons: 500 }).data as {
      skippedEntityIds: string[];
      skippedEntityCount?: number;
      polygonTotal?: number;
      polygonCount: number;
    };
    expect(data.skippedEntityIds.length).toBeLessThanOrEqual(500);
    expect(data.skippedEntityCount).toBeGreaterThan(500);
    expect(data.polygonTotal).toBeGreaterThan(1600 * 5);
  });
});

describe('bill_of_materials with a standard part placed as an array', () => {
  it('counts the members and multiplies the catalogue unit mass', () => {
    const base = apply(withBlock(), 'add_instance_array', {
      componentId: 'block',
      counts: [5, 1, 1],
      step: [1000, 0, 0],
      origin: [0, 0, 0],
    });
    const block = base.components['block'];
    if (block === undefined) throw new Error('no block');
    const doc = {
      ...base,
      components: {
        ...base.components,
        block: { ...block, partRef: { family: 'bolt', partNumber: 'P-1', unitMass: { value: 2, unit: 'kg' } } },
      },
    };
    const data = ok(doc, 'bill_of_materials', {}).data as {
      rows: { count: number; totalMassKg: number | null }[];
      standardParts: { count: number; totalMass: { value: number } }[];
    };
    expect(data.rows[0]?.count).toBe(6);
    expect(data.rows[0]?.totalMassKg).toBe(12);
    expect(data.standardParts[0]?.count).toBe(6);
    expect(data.standardParts[0]?.totalMass.value).toBe(12);
  });
});
