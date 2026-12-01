import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { exactEntityBoundsInDoc } from '@core/geometry/kernelBounds';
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

describe('exactEntityBoundsInDoc', () => {
  it('follows the kernel box when there is one and the mesh / analytic box otherwise', () => {
    const doc = scene([]);
    const ring = doc.entities['ring']!;
    expect(exactEntityBoundsInDoc(doc, ring, kernel)).toEqual(TIGHT);
    expect(exactEntityBoundsInDoc(doc, ring, null)).toEqual(entityBoundsInDoc(doc, ring));
    expect(entityBoundsInDoc(doc, ring).max[0]).not.toBe(TIGHT.max[0]);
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
});
