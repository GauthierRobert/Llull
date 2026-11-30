/** VIS1-5b: review style of instance-array members (profile and hidden rules, BCF snapshots, render_animation) against the same parts as explicit instances. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { type SceneLimits, collectSceneGeometry } from '@core/commands/render/realistic/sceneGeometry';
import { MaterialBank } from '@core/commands/render/realistic/sceneMaterials';
import { unzip } from '@lib/zipRead';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { applyReviewStyle, resolveReviewStyle } from '@core/commands/render/reviewStyle';
import { styleViewpoint } from '@core/commands/exchange/bcf/bcfColouring';
import { memberAsInstance } from '@core/geometry/instanceArrays';
import type { InstanceArray } from '@core/model/instanceArray';
import type { InstanceEntity } from '@core/model/types';
import { apply, ok } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';

function withBlock(): CadDocument {
  const doc = apply(createEmptyDocument(), 'add_box', { size: [500, 500, 500], anchor: 'center' });
  return apply(doc, 'create_component', { name: 'Block', entityIds: doc.order, componentId: 'block' });
}

const GRID = { componentId: 'block', counts: [4, 1, 1], step: [1000, 0, 0], origin: [0, 0, 0] };
const arrayDoc = (): CadDocument => apply(withBlock(), 'add_instance_array', GRID);
const explicit = (): CadDocument => {
  let doc = withBlock();
  for (let i = 0; i < 4; i++) doc = apply(doc, 'insert_instance', { componentId: 'block', position: [i * 1000, 0, 0] });
  return doc;
};
const arrayId = (doc: CadDocument): string => Object.keys(doc.instanceArrays ?? {})[0] ?? '';
const memberAt = (doc: CadDocument, index: number): string => `${arrayId(doc)}#${index}`;
const instanceAt = (doc: CadDocument, x: number): string =>
  Object.values(doc.entities).find((e) => e.kind === 'instance' && e.position[0] === x && e.id !== 'instance-1.1')?.id ?? '';

const withProfile = (doc: CadDocument, rules: unknown[], extra: Record<string, unknown> = {}): CadDocument => {
  const defined = apply(doc, 'define_colour_profile', { id: 'p', name: 'P', rules, ...extra });
  return apply(defined, 'set_active_colour_profile', { profileId: 'p' });
};
const view = { view: 'front', mode: 'vector', width: 240, height: 120, showAxes: false, showGrid: false } as const;
const shape = (svg: string): string =>
  svg
    .split('\n')
    .filter((line) => /<polygon|<g opacity|<g transform/.test(line))
    .sort()
    .join('\n');
const drawn = (doc: CadDocument): { svg: string; summary: string; legend: Array<{ count: number }> } => {
  const result = ok(doc, 'render_view', view);
  const data = result.data as { svg: string; legend: Array<{ count: number }> };
  return { svg: shape(data.svg), summary: result.summary, legend: data.legend };
};
const counts = (summary: string): string => summary.replace(/\s+/g, ' ');

describe('colour-profile rules reach instance-array members', () => {
  const colour = [{ id: 'inst', when: { property: 'kind', equals: 'instance' }, colour: '#336699', legend: 'Instances' }];

  it('a rule colours members like the equivalent explicit instances (picture, legend count, coloured count)', () => {
    const [a, e] = [withProfile(arrayDoc(), colour), withProfile(explicit(), colour)];
    const [fromArray, fromInstances] = [drawn(a), drawn(e)];
    expect(fromArray.svg).toBe(fromInstances.svg);
    expect(fromArray.legend[0]?.count).toBe(5);
    expect(fromArray.legend).toEqual(fromInstances.legend);
    expect(counts(fromArray.summary)).toContain('profile p: 5 coloured');
    expect(counts(fromArray.summary)).toBe(counts(fromInstances.summary));
    const resolved = resolveReviewStyle(a, {});
    const styled = applyReviewStyle(a, 'style' in resolved ? resolved.style : (undefined as never), undefined, undefined);
    const member = memberAsInstance((a.instanceArrays ?? {})[arrayId(a)] as InstanceArray, 2);
    expect(styled.memberView?.(member as InstanceEntity)?.color).toBe('#336699');
    expect(styled.memberView?.(member as InstanceEntity)?.materialId).toBeUndefined();
    expect(fromArray.summary).not.toContain('do not match');
    expectPure(a, () => execute(a, 'render_view', view));
  });

  it('component, layer and material rules and the profile default colour apply through the array', () => {
    for (const rule of [
      { property: 'componentId', equals: 'block' },
      { property: 'layerName', equals: 'Layer 0' },
    ]) {
      const rules = [{ id: 'r', when: rule, colour: '#aa2222', legend: 'R' }];
      expect(drawn(withProfile(arrayDoc(), rules)).svg).toBe(drawn(withProfile(explicit(), rules)).svg);
      expect(drawn(withProfile(arrayDoc(), rules)).legend[0]?.count).toBe(5);
    }
    const never = [{ id: 'n', when: { property: 'kind', equals: 'wall' }, colour: '#111111', legend: 'Walls' }];
    const defaulted = (doc: CadDocument): CadDocument => withProfile(doc, never, { defaultColour: '#22aa22' });
    expect(drawn(defaulted(arrayDoc())).svg).toBe(drawn(defaulted(explicit())).svg);
    const resolved = resolveReviewStyle(defaulted(arrayDoc()), {});
    const member = memberAsInstance((arrayDoc().instanceArrays ?? {})[arrayId(arrayDoc())] as InstanceArray, 0);
    const styled = applyReviewStyle(
      defaulted(arrayDoc()),
      'style' in resolved ? resolved.style : (undefined as never),
      undefined,
      undefined,
    );
    expect(styled.memberView?.(member as InstanceEntity)?.color).toBe('#22aa22');
  });

  it('a rule on the material of the array, or on a layer the array lost, matches members only where they have the property', () => {
    const steel = [{ id: 's', when: { property: 'materialId', equals: 'steel' }, colour: '#888888', legend: 'Steel' }];
    const made = apply(withBlock(), 'add_instance_array', { ...GRID, materialId: 'steel' });
    expect(drawn(withProfile(made, steel)).legend[0]?.count).toBe(4);
    expect(drawn(withProfile(arrayDoc(), steel)).legend[0]?.count).toBe(0);
    const orphan: CadDocument = { ...made, layers: {} };
    const layered = [{ id: 'l', when: { property: 'layerName', equals: 'Layer 0' }, colour: '#888888', legend: 'L' }];
    expect(drawn(withProfile(orphan, layered)).legend[0]?.count).toBe(0);
  });

  it('defaultVisible false with one exception, a kind rule and an id rule equal the explicit twin', () => {
    const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 20000 };
    const setup = (doc: CadDocument, shown: string, ruled: string): { svg: string; summary: string; legend: Array<{ count: number }> } => {
      const profiled = withProfile(doc, [
        { id: 'one', when: { property: 'id', equals: ruled }, colour: '#aa0000', legend: 'One' },
        { id: 'inst', when: { property: 'kind', equals: 'instance' }, colour: '#00aa00', legend: 'Inst' },
      ]);
      const saved = execute(profiled, 'save_viewpoint', { name: 'v', camera, visibility: { defaultVisible: false, exceptions: [shown] } });
      const result = ok(saved.document, 'render_view', { ...view, viewpointId: saved.affected[0] });
      const data = result.data as { svg: string; legend: Array<{ count: number }> };
      return { svg: shape(data.svg), summary: result.summary, legend: data.legend };
    };
    const [a, e] = [arrayDoc(), explicit()];
    const fromArray = setup(a, memberAt(a, 1), memberAt(a, 1));
    const fromInstances = setup(e, instanceAt(e, 1000), instanceAt(e, 1000));
    expect(fromArray.svg).toBe(fromInstances.svg);
    expect(fromArray.legend).toEqual(fromInstances.legend);
    expect(fromArray.legend[0]?.count).toBe(1);
    expect(fromArray.legend[1]?.count).toBe(0);
  });

  it('a hidden rule removes the members (counted in the summary) and the picture equals the explicit twin', () => {
    const hide = [{ id: 'h', when: { property: 'kind', equals: 'instance' }, colour: '#000000', hidden: true, legend: 'Hidden' }];
    const [a, e] = [withProfile(arrayDoc(), hide), withProfile(explicit(), hide)];
    const fromArray = drawn(a);
    expect(fromArray.svg).toBe(drawn(e).svg);
    expect(fromArray.svg).not.toBe(drawn(arrayDoc()).svg);
    expect(fromArray.summary).toContain('5 hidden');
    expect(fromArray.legend[0]?.count).toBe(0);
    const listed = ok(a, 'visible_entity_ids', {}).data as { visibleEntityIds: string[]; visibleEntityCount: number };
    expect(listed.visibleEntityIds.some((id) => id.includes('#'))).toBe(false);
  });

  it('a rule on the member id hides one member, as on the explicit instance, and combines with a viewpoint exception', () => {
    const a = arrayDoc();
    const e = explicit();
    const hideOne = (doc: CadDocument, id: string): CadDocument =>
      withProfile(doc, [{ id: 'h', when: { property: 'id', equals: id }, colour: '#000000', hidden: true, legend: 'One' }]);
    const [ha, he] = [hideOne(a, memberAt(a, 2)), hideOne(e, instanceAt(e, 2000))];
    expect(drawn(ha).svg).toBe(drawn(he).svg);
    expect(drawn(ha).summary).toContain('1 hidden');
    expect(drawn(ha).svg).not.toBe(drawn(a).svg);
    const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 20000 };
    const saved = execute(ha, 'save_viewpoint', { name: 'v', camera, visibility: { defaultVisible: true, exceptions: [memberAt(a, 0)] } });
    const both = ok(saved.document, 'render_view', { ...view, viewpointId: saved.affected[0] });
    expect(both.summary).toContain('2 hidden');
    const listed = ok(saved.document, 'visible_entity_ids', { viewpointId: saved.affected[0] }).data as { visibleEntityIds: string[] };
    expect(listed.visibleEntityIds.filter((id) => id.includes('#')).sort()).toEqual([memberAt(a, 1), memberAt(a, 3)]);
  });

  it('colours and review dimming compose: a highlighted member keeps the rule colour, the others are dimmed', () => {
    const [a, e] = [withProfile(arrayDoc(), colour), withProfile(explicit(), colour)];
    const shaded = (doc: CadDocument, id: string): string =>
      shape((ok(doc, 'render_view', { ...view, shading: 'review', highlightEntityIds: [id] }).data as { svg: string }).svg);
    expect(shaded(a, memberAt(a, 1))).toBe(shaded(e, instanceAt(e, 1000)));
  });

  it('says what members still do not match: a rule on a property only plugins provide', () => {
    const plugin = [{ id: 'p', when: { property: 'service', equals: 'water' }, colour: '#0000ff', legend: 'Water' }];
    expect(drawn(withProfile(arrayDoc(), plugin)).summary).toContain('do not match instance-array members');
    expect(drawn(withProfile(explicit(), plugin)).summary).not.toContain('do not match');
    expect(drawn(withProfile(arrayDoc(), colour)).summary).not.toContain('do not match');
  });

  it('a profile over an array that cannot be decoded styles nothing and does not throw', () => {
    const doc = withProfile(arrayDoc(), colour);
    const id = arrayId(doc);
    const broken: CadDocument = { ...doc, instanceArrays: { [id]: { ...(doc.instanceArrays ?? {})[id]!, transforms: 'AAAA' } } };
    expect(ok(broken, 'render_view', view).summary).toContain('Rendered');
  });
});

describe('export_bcf snapshots draw members through the viewpoint style', () => {
  const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 6000 };
  const reviewed = (doc: CadDocument, visibility: unknown, profile: boolean): CadDocument => {
    let next = doc;
    if (profile)
      next = withProfile(next, [{ id: 'inst', when: { property: 'kind', equals: 'instance' }, colour: '#336699', legend: 'Instances' }]);
    next = apply(next, 'save_viewpoint', { name: 'v', camera, ...(visibility === undefined ? {} : { visibility }) });
    return apply(next, 'create_review_issue', { title: 'T', viewpointIds: ['vp-1'], entityIds: [next.order[0] ?? ''] });
  };
  const snapshot = (doc: CadDocument): string => {
    const result = execute(doc, 'export_bcf', { snapshotWidth: 96, snapshotHeight: 64 });
    expect(result.rejected, result.summary).toBeUndefined();
    const entries = unzip(Buffer.from((result.data as { base64: string }).base64, 'base64'));
    const png = (Array.isArray(entries) ? entries : []).find((entry) => entry.name.endsWith('.png'));
    return Buffer.from(png?.data ?? []).toString('base64');
  };

  it('a member hidden by a visibility exception is not in the snapshot: same picture as the hidden explicit instance', () => {
    const a = arrayDoc();
    const e = explicit();
    const hiddenA = snapshot(reviewed(a, { defaultVisible: true, exceptions: [memberAt(a, 1)] }, false));
    const hiddenE = snapshot(reviewed(e, { defaultVisible: true, exceptions: [instanceAt(e, 1000)] }, false));
    expect(hiddenA.length).toBeGreaterThan(0);
    expect(hiddenA).toBe(hiddenE);
    expect(hiddenA).not.toBe(snapshot(reviewed(a, undefined, false)));
  });

  it('the profile colours members in the snapshot like explicit instances', () => {
    const a_ = (): CadDocument => reviewed(arrayDoc(), undefined, true);
    const [a, e] = [arrayDoc(), explicit()];
    const coloured = snapshot(reviewed(a, undefined, true));
    expect(coloured).toBe(snapshot(reviewed(e, undefined, true)));
    const resolved = styleViewpoint(a_(), 'vp-1', undefined, true);
    const member = memberAsInstance((a_().instanceArrays ?? {})[arrayId(a_())] as InstanceArray, 1);
    expect('code' in resolved ? '' : resolved.memberView?.(member as InstanceEntity)?.color).toBe('#336699');
    expect('code' in styleViewpoint(a_(), 'vp-1', undefined, false)).toBe(false);
  });

  it('colours: false draws the members as stored', () => {
    const a = reviewed(arrayDoc(), { defaultVisible: true, exceptions: [memberAt(arrayDoc(), 1)] }, false);
    const plain = execute(a, 'export_bcf', { snapshotWidth: 96, snapshotHeight: 64, colours: false });
    expect(plain.rejected, plain.summary).toBeUndefined();
    const pngOf = (result: typeof plain): string => {
      const entries = unzip(Buffer.from((result.data as { base64: string }).base64, 'base64'));
      return Buffer.from((Array.isArray(entries) ? entries : []).find((entry) => entry.name.endsWith('.png'))?.data ?? []).toString(
        'base64',
      );
    };
    const opts = { snapshotWidth: 96, snapshotHeight: 64 };
    expect(pngOf(plain)).not.toBe(snapshot(a));
    expect(pngOf(plain)).toBe(pngOf(execute(reviewed(arrayDoc(), undefined, false), 'export_bcf', opts)));
  });
});

describe('render_animation with instance arrays', () => {
  const spin = (doc: CadDocument): CadDocument => {
    const arm = apply(doc, 'add_box', { size: [100, 20, 10], position: [-1500, 0, 0], anchor: 'center' });
    const id = arm.order[arm.order.length - 1] ?? '';
    return apply(arm, 'animate', { targetId: id, mode: 'spin', speed: 3.14159265359, axis: [0, 0, 1], pivot: [-1500, 0, 0] });
  };
  const frames = (doc: CadDocument): string[] => {
    const result = execute(doc, 'render_animation', {
      source: { kind: 'clips', duration: 1 },
      fps: 2,
      width: 96,
      height: 72,
      format: 'frames',
      camera: { view: 'top' },
    });
    expect(result.rejected, result.summary).toBeUndefined();
    return (result.data as { files: Array<{ fileName: string; base64: string }> }).files
      .filter((file) => file.fileName.startsWith('frame-'))
      .map((file) => file.base64);
  };

  it('members are drawn as stored in every frame: the frames equal the explicit instances', () => {
    const fromArray = frames(spin(arrayDoc()));
    expect(fromArray.length).toBeGreaterThan(1);
    expect(fromArray).toEqual(frames(spin(explicit())));
    expect(fromArray[0]).not.toBe(frames(spin(withBlock()))[0]);
    expect(fromArray[0]).toBe(frames(spin(arrayDoc()))[0]);
  });
});

describe('omitted members (VIS1-3) are absent from every review-style path, like the explicit twin without them', () => {
  const omitted = (): CadDocument => apply(arrayDoc(), 'delete_entities', { ids: [memberAt(arrayDoc(), 2)] });
  const twin = (): CadDocument => {
    let doc = withBlock();
    for (const x of [0, 1000, 3000]) doc = apply(doc, 'insert_instance', { componentId: 'block', position: [x, 0, 0] });
    return doc;
  };
  const colour = [{ id: 'inst', when: { property: 'kind', equals: 'instance' }, colour: '#336699', legend: 'Instances' }];
  const byId = [{ id: 'one', when: { property: 'id', equals: 'x' }, colour: '#996633', legend: 'One' }];

  it('colour rules (whole-array and per-member paths) count and colour only the present members', () => {
    const [a, e] = [withProfile(omitted(), colour), withProfile(twin(), colour)];
    expect(drawn(a).svg).toBe(drawn(e).svg);
    expect(drawn(a).legend[0]?.count).toBe(4);
    expect(counts(drawn(a).summary)).toContain('profile p: 4 coloured');
    const perMember = withProfile(omitted(), [...colour, ...byId]);
    expect(drawn(perMember).legend[0]?.count).toBe(4);
    expect(counts(drawn(perMember).summary)).toContain('4 coloured');
  });

  it('a hidden rule and a viewpoint with defaultVisible false count the present members only', () => {
    const hide = [{ id: 'h', when: { property: 'kind', equals: 'instance' }, colour: '#000000', hidden: true, legend: 'Hidden' }];
    expect(drawn(withProfile(omitted(), hide)).summary).toContain('4 hidden');
    const a = omitted();
    const camera = { projection: 'orthographic', eye: [1500, -6000, 0], direction: [0, 1, 0], up: [0, 0, 1], viewHeight: 20000 };
    const saved = apply(a, 'save_viewpoint', { name: 'v', camera, visibility: { defaultVisible: false, exceptions: [memberAt(a, 0)] } });
    const [viewpointId] = Object.keys(saved.review?.viewpoints ?? {}) as [string];
    expect(ok(saved, 'render_view', { ...view, viewpointId }).summary).toContain('3 hidden');
  });

  it('the path-traced scene places the present members only and counts them for the budget', () => {
    const limits: SceneLimits = { maxInstances: 8, maxTriangles: 1_000_000 };
    const placed = (doc: CadDocument): number => collectSceneGeometry(doc, new MaterialBank({}), limits).instanceCount;
    expect(placed(omitted())).toBe(placed(twin()));
    expect(placed(omitted())).toBe(placed(arrayDoc()) - 1);
    const tight: SceneLimits = { ...limits, maxInstances: 4 };
    expect(collectSceneGeometry(omitted(), new MaterialBank({}), tight).overBudget).toBe(false);
    expect(collectSceneGeometry(arrayDoc(), new MaterialBank({}), tight).overBudget).toBe(true);
  });
});
