/** trim / extend / offset_2d on 2D entities placed by position + rotation (review-core P1-1, P1-2): results follow the WORLD geometry. */
import { describe, it, expect } from 'vitest';
import type { CadDocument, LineEntity, RectangleEntity, Vec3 } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { applyEulerXYZ } from '@lib/eulerRotation';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { build, pline } from '../helpers/addEntity';

const ORIGIN: Vec3 = [0, 0, 0];
const world = (e: { position: Vec3; rotation: Vec3 }, [x, y]: readonly number[]): Vec3 => {
  const p = applyEulerXYZ([x ?? 0, y ?? 0, 0], ORIGIN, e.rotation);
  return [p[0] + e.position[0], p[1] + e.position[1], p[2] + e.position[2]];
};
const closeTo = (actual: readonly number[], expected: readonly number[]): void =>
  expected.forEach((v, i) => expect(actual[i]).toBeCloseTo(v, 9));
const apply = (doc: CadDocument, name: string, params: object): CadDocument => {
  const r = execute(doc, name, params);
  expect(r.rejected, r.summary).toBeUndefined();
  return r.document;
};

describe('trim / extend across entity frames', () => {
  it('trims a line at a boundary drawn with a position (world x = 7)', () => {
    const {
      doc,
      ids: [id, boundaryId],
    } = build(pline([0, 0, 10, 0]), pline([0, -5, 0, 5], { position: [7, 0, 0] }));
    const r = execute(doc, 'trim', { id, boundaryId });
    expect(r.affected).toEqual([id]);
    const line = r.document.entities[id!] as LineEntity;
    expect(line.start).toEqual([0, 0]);
    closeTo(line.end, [7, 0]);
    expect(r.summary).toContain('at [7.000, 0.000]');
    expect(r.document.order).toEqual(doc.order);
  });

  it('extends a moved line to a boundary in world space, in the line’s own frame', () => {
    const {
      doc,
      ids: [id, boundaryId],
    } = build(pline([0, 0, 3, 0], { position: [100, 0, 0] }), pline([110, -5, 110, 5]));
    const r = execute(doc, 'extend', { id, boundaryId });
    expect(r.affected).toEqual([id]);
    const line = r.document.entities[id!] as LineEntity;
    closeTo(line.end, [10, 0]);
    closeTo(world(line, line.end), [110, 0, 0]);
  });

  it('trims at a rotated boundary (a horizontal line turned 90° about Z)', () => {
    const built = build(pline([0, 0, 10, 0]), pline([0, 0, 10, 0], { position: [6, -5, 0] }));
    const [id, boundaryId] = built.ids;
    const doc = apply(built.doc, 'rotate_entity', { id: boundaryId, delta: [0, 0, Math.PI / 2] });
    const r = execute(doc, 'trim', { id, boundaryId });
    expect(r.affected).toEqual([id]);
    closeTo((r.document.entities[id!] as LineEntity).end, [6, 0]);
  });

  it('trims a line on a vertical plane at a boundary on the same plane', () => {
    const built = build(pline([0, 0, 10, 0], { position: [0, 3, 0] }), pline([0, -5, 0, 5], { position: [4, 3, 0] }));
    const [id, boundaryId] = built.ids;
    let doc = apply(built.doc, 'rotate_entity', { id, delta: [Math.PI / 2, 0, 0] });
    doc = apply(doc, 'rotate_entity', { id: boundaryId, delta: [Math.PI / 2, 0, 0] });
    const r = execute(doc, 'trim', { id, boundaryId });
    expect(r.affected).toEqual([id]);
    const line = r.document.entities[id!] as LineEntity;
    closeTo(line.start, [4, 0]);
    expect(line.end).toEqual([10, 0]);
    closeTo(world(line, line.start), [4, 3, 0]);
  });

  it('refuses a boundary off the line’s plane, and an endpoint already on the boundary', () => {
    const lifted = build(pline([0, 0, 10, 0]), pline([0, -5, 0, 5], { position: [7, 0, 2] }));
    const r = execute(lifted.doc, 'trim', { id: lifted.ids[0], boundaryId: lifted.ids[1] });
    expectNoOp(r, lifted.doc);
    expect(r.summary).toContain('not in the plane');
    const meeting = build(pline([0, 0, 7, 0]), pline([0, -5, 0, 5], { position: [7, 0, 0] }));
    const already = execute(meeting.doc, 'extend', { id: meeting.ids[0], boundaryId: meeting.ids[1] });
    expectNoOp(already, meeting.doc);
    expect(already.summary).toContain('already ends');
  });

  it('is pure', () => {
    const { doc, ids } = build(pline([0, 0, 10, 0]), pline([0, -5, 0, 5], { position: [7, 0, 0] }));
    expectPure(doc, () => execute(doc, 'trim', { id: ids[0], boundaryId: ids[1] }));
    expectPure(doc, () => execute(doc, 'extend', { id: ids[0], boundaryId: ids[1] }));
  });
});

describe('offset_2d on a rotated rectangle', () => {
  const corners = (r: RectangleEntity): Vec3[] =>
    [
      [0, 0],
      [r.width, 0],
      [r.width, r.height],
      [0, r.height],
    ].map((p) => world(r, p));
  const box = (points: Vec3[]): { min: number[]; max: number[] } => ({
    min: [0, 1, 2].map((k) => Math.min(...points.map((p) => p[k]!))),
    max: [0, 1, 2].map((k) => Math.max(...points.map((p) => p[k]!))),
  });

  it.each<[string, Vec3, number, number]>([
    ['turned 90° about Z', [0, 0, Math.PI / 2], 0, 1],
    ['on a vertical XZ plane', [Math.PI / 2, 0, 0], 0, 2],
  ])('stays concentric when %s', (_label, delta, u, v) => {
    const built = build(['draw_rectangle', { width: 10, height: 4, position: [2, 3, 1] }]);
    const [id] = built.ids;
    const doc = apply(built.doc, 'rotate_entity', { id, delta });
    const r = execute(doc, 'offset_2d', { id, distance: 1 });
    expect(r.affected).toHaveLength(1);
    expect(r.document.order).toEqual([...doc.order, r.affected[0]]);
    const source = box(corners(doc.entities[id!] as RectangleEntity));
    const offset = box(corners(r.document.entities[r.affected[0]!] as RectangleEntity));
    for (const k of [u, v]) {
      expect(offset.min[k]).toBeCloseTo(source.min[k]! - 1, 9);
      expect(offset.max[k]).toBeCloseTo(source.max[k]! + 1, 9);
    }
    const normal = 3 - u - v;
    expect(offset.min[normal]).toBeCloseTo(source.min[normal]!, 9);
    expect(offset.max[normal]).toBeCloseTo(source.max[normal]!, 9);
  });

  it('refuses an inward offset that collapses the rotated rectangle, and is pure', () => {
    const built = build(['draw_rectangle', { width: 10, height: 4 }]);
    const doc = apply(built.doc, 'rotate_entity', { id: built.ids[0], delta: [0, 0, 1] });
    expectNoOp(execute(doc, 'offset_2d', { id: built.ids[0], distance: -2 }), doc);
    expectPure(doc, () => execute(doc, 'offset_2d', { id: built.ids[0], distance: 1 }));
  });
});
