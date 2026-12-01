import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { createBoundsReader } from '@core/geometry/kernelBounds';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { CadDocument, Entity, Vec3 } from '@core/model/types';
import { build } from '../helpers/addEntity';
import { fakeKernel } from '../helpers/fakeKernel';

/** A tilted ring whose analytic box is not its tight box; the fake kernel answers TIGHT, asymmetric in x (centre 100). */
const TIGHT: { min: Vec3; max: Vec3 } = { min: [-1000, -1000, -1000], max: [1200, 1000, 1000] };
const kernel = fakeKernel({ shapeBounds: TIGHT });
const withKernel = { ...defaultContext(), kernel };
const noKernel = defaultContext();

function scene(boxes: readonly (readonly [number, number, number])[]): CadDocument {
  const { doc } = build(['add_box', { size: [2, 2, 2], position: [0, 0, 0] }]);
  const layerId = doc.entities[doc.order[0]!]!.layerId;
  const ring = {
    id: 'ring',
    kind: 'revolution',
    color: '#c8553d',
    layerId,
    position: [0, 0, 0],
    rotation: [0.5, 0, 0],
    profile: [
      [900, 0],
      [1060, 0],
      [1060, 100],
      [900, 100],
    ],
    axis: [0, 1, 0],
    angle: 4.71238898,
    segments: 32,
  } as unknown as Entity;
  const entities: Record<string, Entity> = { ring };
  const order = ['ring'];
  boxes.forEach((position, i) => {
    const box = { ...doc.entities[doc.order[0]!]!, id: `b${i}`, position } as Entity;
    entities[box.id] = box;
    order.push(box.id);
  });
  return { ...doc, entities, order };
}

const posX = (doc: CadDocument, id: string): number => (doc.entities[id]!.position as Vec3)[0];

/** A kernel that refuses (null evaluate) every recipe of the entities in `refused` and answers TIGHT for the rest. */
function refusing(...refused: string[]): GeometryKernel {
  const base = fakeKernel({ shapeBounds: TIGHT });
  const evaluate = base.evaluate.bind(base);
  base.evaluate = (recipe) => (recipe.op === 'solid' && refused.includes(recipe.entity.id) ? null : evaluate(recipe));
  return base;
}

function twoRings(): CadDocument {
  const doc = scene([[3000, 0, 0]]);
  const ring = doc.entities['ring']!;
  return {
    ...doc,
    entities: { ...doc.entities, ring2: { ...ring, id: 'ring2', position: [0, 5000, 0] } as Entity },
    order: [...doc.order, 'ring2'],
  };
}

describe('createBoundsReader', () => {
  it('follows the kernel box with source exact, and the mesh box with source conservative without a kernel', () => {
    const doc = scene([]);
    const ring = doc.entities['ring']!;
    expect(createBoundsReader(doc, kernel).read(ring)).toEqual({ bounds: TIGHT, source: 'exact' });
    const meshed = createBoundsReader(doc, null);
    expect(meshed.read(ring)).toEqual({ bounds: entityBoundsInDoc(doc, ring), source: 'conservative' });
    expect(meshed.fallbackIds()).toEqual([]);
    expect(entityBoundsInDoc(doc, ring).max[0]).not.toBe(TIGHT.max[0]);
  });

  it('a closed-form box reads exact without the kernel', () => {
    const doc = scene([[3000, 0, 0]]);
    expect(createBoundsReader(doc, null).read(doc.entities['b0']!).source).toBe('exact');
  });

  it('a kernel refusal falls back to the mesh box, is named, and trips the breaker for the rest of the run', () => {
    const doc = twoRings();
    const reader = createBoundsReader(doc, refusing('ring'));
    expect(reader.read(doc.entities['ring']!).source).toBe('conservative');
    expect(reader.read(doc.entities['ring2']!).source).toBe('conservative');
    expect(reader.fallbackIds()).toEqual(['ring', 'ring2']);
  });

  it('a nested instance under a non-uniform parent scale is conservative (geometric-mean expansion), exact under a uniform one', () => {
    const doc = scene([]);
    const ring = doc.entities['ring']!;
    const inner = { id: 'inner', name: 'A', entities: { ring }, order: ['ring'] };
    const nested = {
      ...ring,
      id: 'n',
      kind: 'instance',
      componentId: 'inner',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    } as unknown as Entity;
    const outer = { id: 'outer', name: 'B', entities: { n: nested }, order: ['n'] };
    const withComponents: CadDocument = { ...doc, components: { ...doc.components, inner: inner as never, outer: outer as never } };
    const instanceAt = (scale: Vec3): Entity =>
      ({
        ...ring,
        id: 'inst',
        kind: 'instance',
        componentId: 'outer',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale,
      }) as unknown as Entity;
    expect(createBoundsReader(withComponents, kernel).read(instanceAt([2, 1, 1])).source).toBe('conservative');
    expect(createBoundsReader(withComponents, kernel).read(instanceAt([2, 2, 2])).source).toBe('exact');
  });

  it('an instance is the merge of the exact boxes of its expanded children', () => {
    const doc = scene([]);
    const ring = doc.entities['ring']!;
    const made = execute({ ...doc, entities: {}, order: [] }, 'create_component', { name: 'C', entityIds: [] }, noKernel);
    const componentId = Object.keys(made.document.components)[0] ?? 'missing';
    const component = { id: componentId, name: 'C', entities: { ring }, order: ['ring'] };
    const withComponent: CadDocument = { ...doc, components: { ...doc.components, [componentId]: component as never } };
    const instance = {
      ...doc.entities['ring']!,
      id: 'inst',
      kind: 'instance',
      componentId,
      position: [100, 0, 0],
      rotation: [0, 0, 0],
    } as unknown as Entity;
    const reading = createBoundsReader(withComponent, kernel).read(instance);
    expect(reading.source).toBe('exact');
    expect(reading.bounds.max[0]).toBeCloseTo(TIGHT.max[0], 9);
    expect(createBoundsReader(withComponent, null).read(instance).source).toBe('conservative');
  });
});

describe('kernel-optional bounds consumers follow the exact box', () => {
  it('align: max-x of the ring is the kernel max', () => {
    const doc = scene([[3000, 0, 0]]);
    const input = { targetIds: ['ring'], edge: 'max-x', referenceId: 'b0' };
    const exact = execute(doc, 'align', input, withKernel);
    expect(exact.affected).toEqual(['ring']);
    expect(posX(exact.document, 'ring')).toBeCloseTo(3001 - 1200, 9);
    const mesh = execute(doc, 'align', input, noKernel);
    expect(posX(mesh.document, 'ring')).not.toBeCloseTo(3001 - 1200, 3);
  });

  it('align failure: a missing reference is a no-op', () => {
    const r = execute(scene([]), 'align', { targetIds: ['ring'], edge: 'max-x', referenceId: 'nope' }, withKernel);
    expect(r.affected).toEqual([]);
  });

  it('distribute: the middle part lands halfway between the exact centres', () => {
    const doc = scene([
      [300, 0, 0],
      [1000, 0, 0],
    ]);
    const input = { targetIds: ['ring', 'b0', 'b1'], axis: 'x' };
    const exact = execute(doc, 'distribute', input, withKernel);
    expect(exact.affected).toEqual(['b0']);
    expect(posX(exact.document, 'b0')).toBeCloseTo((100 + 1000) / 2, 9);
    const mesh = execute(doc, 'distribute', input, noKernel);
    expect(posX(mesh.document, 'b0')).not.toBeCloseTo(550, 3);
  });

  it('distribute failure: fewer than two ids is a no-op', () => {
    expect(execute(scene([]), 'distribute', { targetIds: ['ring'], axis: 'x' }, withKernel).affected).toEqual([]);
  });

  it('stack_on: the box sits on the exact top of the ring', () => {
    const doc = scene([[0, 0, 5000]]);
    const exact = execute(doc, 'stack_on', { movingId: 'b0', baseId: 'ring' }, withKernel);
    expect((exact.document.entities['b0']!.position as Vec3)[2]).toBeCloseTo(1000 + 1, 9);
    const mesh = execute(doc, 'stack_on', { movingId: 'b0', baseId: 'ring' }, noKernel);
    expect((mesh.document.entities['b0']!.position as Vec3)[2]).not.toBeCloseTo(1001, 3);
  });

  it('stack_on failure: a missing base is a no-op', () => {
    expect(execute(scene([[0, 0, 5000]]), 'stack_on', { movingId: 'b0', baseId: 'nope' }, withKernel).affected).toEqual([]);
  });

  it('find_entities: an overlap filter sees the part beyond the mesh box but inside the exact one', () => {
    const doc = scene([]);
    const input = { overlapsBBox: [[1150, -1, -1] as Vec3, [1190, 1, 1] as Vec3] as [Vec3, Vec3] };
    const ids = (ctx: ExecutionContext): string[] =>
      (execute(doc, 'find_entities', input, ctx).data as { matches: { id: string }[] }).matches.map((e) => e.id);
    expect(ids(withKernel)).toEqual(['ring']);
    expect(ids(noKernel)).toEqual([]);
  });

  it('find_contacts: a part 1150 away touches the exact ring box only', () => {
    const doc = scene([[1200.5, 0, 0]]);
    const pairs = (ctx: ExecutionContext): number => (execute(doc, 'find_contacts', {}, ctx).data as { pairs: unknown[] }).pairs.length;
    expect(pairs(withKernel)).toBe(1);
    expect(pairs(noKernel)).toBe(0);
  });

  it('section_box_report: the exact box crosses a cut the mesh box stays clear of', () => {
    const base = scene([]);
    const made = execute(base, 'set_section_box', { name: 'cut', min: [1150, -5, -5], max: [1190, 5, 5] }, noKernel);
    const id = made.affected[0]!;
    const classes = (ctx: ExecutionContext): unknown =>
      (execute(made.document, 'section_box_report', { id }, ctx).data as { crossing: string[] }).crossing;
    expect(classes(withKernel)).toEqual(['ring']);
    expect(classes(noKernel)).toEqual([]);
  });

  it('align: a kernel refusal on one part uses the mesh box for it, the exact box for the other, and names the fallback', () => {
    const doc = twoRings();
    const r = execute(
      doc,
      'align',
      { targetIds: ['ring', 'ring2'], edge: 'max-x', referenceId: 'b0' },
      { ...defaultContext(), kernel: refusing('ring2') },
    );
    expect(posX(r.document, 'ring')).toBeCloseTo(3001 - 1200, 9);
    expect(posX(r.document, 'ring2')).not.toBeCloseTo(3001 - 1200, 3);
    expect(r.summary).toContain('ring2');
    expect((r.data as { boundsFallback: string[] }).boundsFallback).toEqual(['ring2']);
    expect(r.document.featureHistory.at(-1)?.params).toMatchObject({ boundsFallback: ['ring2'] });
    const typo = execute(doc, 'align', { targetIds: ['ring'], edge: 'max-x', referenceId: 'b0', Edge: 'min-x' }, withKernel);
    expect(typo.affected).toEqual([]);
    expect(typo.summary).toContain('unknown param');
    const replayed = execute(doc, 'align', { targetIds: ['ring'], edge: 'max-x', referenceId: 'b0', boundsFallback: ['x'] }, withKernel);
    expect(replayed.affected).toEqual(['ring']);
    const clean = execute(doc, 'align', { targetIds: ['ring'], edge: 'max-x', referenceId: 'b0' }, withKernel);
    expect(clean.document.featureHistory.at(-1)?.params).not.toHaveProperty('boundsFallback');
    expect(clean.data).toBeUndefined();
  });

  it('find_entities: no spatial filter skips the kernel and its provenance; a mesh-box overlap passes without evaluating', () => {
    const doc = scene([]);
    const probe = fakeKernel({ shapeBounds: TIGHT });
    const plain = execute(doc, 'find_entities', { kind: 'revolution' }, { ...defaultContext(), kernel: probe });
    expect(plain.provenance).toEqual({ kernel: 'none', exactRequested: false });
    const unrotated = { ...doc.entities['ring']!, rotation: [0, 0, 0] } as Entity;
    const flat: CadDocument = { ...doc, entities: { ...doc.entities, ring: unrotated } };
    const hit = execute(
      flat,
      'find_entities',
      { overlapsBBox: [[0, 0, 0] as Vec3, [900, 900, 50] as Vec3] as [Vec3, Vec3] },
      { ...defaultContext(), kernel: probe },
    );
    expect((hit.data as { matches: { id: string }[] }).matches.map((m) => m.id)).toContain('ring');
    expect(probe.calls.filter((call) => call.op === 'evaluate')).toHaveLength(0);
    expect(hit.provenance).toBeDefined();
  });
});
