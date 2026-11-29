import { describe, it, expect } from 'vitest';
import type { Vec2 } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { build, pline } from '../helpers/addEntity';

const square = (closed: boolean): ReturnType<typeof build> => build(pline([0, 0, 4, 0, 4, 4, 0, 4], { closed }));
const spline = (closed = false): ReturnType<typeof build> =>
  build([
    'draw_spline',
    {
      points: [
        [0, 0],
        [1, 2],
        [3, 2],
        [4, 0],
      ],
      closed,
    },
  ]);
const pointsOf = (r: ReturnType<typeof execute>, id: string): Vec2[] => (r.document.entities[id] as unknown as { points: Vec2[] }).points;

describe('edit_vertices', () => {
  it('is pure', () => {
    const { doc, ids } = square(true);
    expectPure(doc, () => execute(doc, 'edit_vertices', { id: ids[0], ops: [{ op: 'move', index: 0, to: [1, 1] }] }));
  });

  it.each([true, false])('moves, inserts and deletes on a polyline (closed=%s), keeping id, order and closed flag', (closed) => {
    const { doc, ids } = square(closed);
    const id = ids[0]!;
    const r = execute(doc, 'edit_vertices', {
      id,
      ops: [
        { op: 'move', index: 1, to: [5, -1] },
        { op: 'insert', afterIndex: 3, point: [-1, 2] },
        { op: 'delete', index: 0 },
      ],
    });
    expect(r.affected).toEqual([id]);
    expect(r.document.order).toEqual(doc.order);
    expect(pointsOf(r, id)).toEqual([
      [5, -1],
      [4, 4],
      [0, 4],
      [-1, 2],
    ]);
    expect((r.document.entities[id] as { closed: boolean }).closed).toBe(closed);
    expect(r.data).toMatchObject({ vertexCount: 4, move: 1, insert: 1, delete: 1 });
    expect(r.summary).toContain('4 → 4 vertices');
  });

  it('inserts between the last and first vertex of a closed polyline and appends to an open one', () => {
    const closed = square(true);
    const a = execute(closed.doc, 'edit_vertices', { id: closed.ids[0], ops: [{ op: 'insert', afterIndex: 3, point: [0, 2] }] });
    expect(pointsOf(a, closed.ids[0]!)[4]).toEqual([0, 2]);
    const open = square(false);
    const b = execute(open.doc, 'edit_vertices', { id: open.ids[0], ops: [{ op: 'insert', afterIndex: 3, point: [0, 9] }] });
    expect(pointsOf(b, open.ids[0]!).at(-1)).toEqual([0, 9]);
  });

  it('edits spline through-points and keeps it a valid spline', () => {
    const { doc, ids } = spline();
    const r = execute(doc, 'edit_vertices', {
      id: ids[0],
      ops: [
        { op: 'insert', afterIndex: 1, point: [2, 3] },
        { op: 'move', index: 0, to: [-1, 0] },
      ],
    });
    expect(pointsOf(r, ids[0]!)).toHaveLength(5);
    expect(r.document.entities[ids[0]!]!.kind).toBe('spline');
    expect(r.data).toMatchObject({ kind: 'spline', vertexCount: 5 });
  });

  it('replays to identical documents', () => {
    const { doc, ids } = square(true);
    const params = { id: ids[0], ops: [{ op: 'delete', index: 2 }] };
    expect(execute(doc, 'edit_vertices', params).document).toEqual(execute(doc, 'edit_vertices', params).document);
  });

  it.each<[string, (ids: string[]) => object, boolean, string]>([
    ['unknown id', () => ({ id: 'ghost', ops: [{ op: 'delete', index: 0 }] }), true, 'not found'],
    ['wrong kind', ([, line]) => ({ id: line, ops: [{ op: 'delete', index: 0 }] }), true, "expected 'polyline' or 'spline'"],
    ['move out of range', ([id]) => ({ id, ops: [{ op: 'move', index: 4, to: [0, 0] }] }), true, 'out of range'],
    ['insert out of range', ([id]) => ({ id, ops: [{ op: 'insert', afterIndex: 4, point: [0, 0] }] }), true, 'out of range'],
    ['delete out of range', ([id]) => ({ id, ops: [{ op: 'delete', index: 9 }] }), true, 'out of range'],
    ['bad point length', ([id]) => ({ id, ops: [{ op: 'move', index: 0, to: [1] }] }), true, 'two finite numbers'],
    ['bad insert point', ([id]) => ({ id, ops: [{ op: 'insert', afterIndex: 0, point: [1, 2, 3] }] }), true, 'two finite numbers'],
    [
      'closed below 3',
      ([id]) => ({
        id,
        ops: [
          { op: 'delete', index: 0 },
          { op: 'delete', index: 0 },
        ],
      }),
      true,
      'a closed shape needs at least 3',
    ],
    [
      'open below 2 (atomic: the valid first op is not kept)',
      ([id]) => ({ id, ops: [{ op: 'move', index: 0, to: [9, 9] }, ...[0, 0, 0].map((index) => ({ op: 'delete', index }))] }),
      false,
      'op 3 (delete) refused',
    ],
  ])('refuses %s, naming the op and leaving the document unchanged', (_label, params, closed, summary) => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4, 0, 4], { closed }), pline([0, 0, 1, 1]));
    expectNoOp(execute(doc, 'edit_vertices', params(ids)), doc, summary);
  });

  it('refuses invalid params through the registry (empty ops)', () => {
    const { doc, ids } = square(false);
    const r = execute(doc, 'edit_vertices', { id: ids[0], ops: [] });
    expect(r.affected).toEqual([]);
    expect(r.rejected).toBe(true);
  });

  it.each<[string, boolean, object, string]>([
    ['move onto the next vertex', false, { op: 'move', index: 0, to: [4, 0] }, 'coincide'],
    ['insert on top of its predecessor', false, { op: 'insert', afterIndex: 1, point: [4, 0] }, 'coincide'],
    ['insert on top of its successor', false, { op: 'insert', afterIndex: 0, point: [4, 0] }, 'coincide'],
    ['move onto the closing partner', true, { op: 'move', index: 3, to: [0, 0] }, 'coincide'],
    ['move onto the previous vertex (closed wrap)', true, { op: 'move', index: 0, to: [0, 4] }, 'coincide'],
  ])('refuses %s (closed=%s)', (_label, closed, op, summary) => {
    const { doc, ids } = square(closed);
    expectNoOp(execute(doc, 'edit_vertices', { id: ids[0], ops: [op] }), doc, summary);
  });

  it('refuses a delete that brings equal vertices together (closed wrap) but allows moves to distinct spots', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4, 0, 0, 0, 4], { closed: true }));
    expectNoOp(execute(doc, 'edit_vertices', { id: ids[0], ops: [{ op: 'delete', index: 4 }] }), doc, 'coincide');
    const ok = execute(doc, 'edit_vertices', { id: ids[0], ops: [{ op: 'move', index: 3, to: [1, 1] }] });
    expect(ok.affected).toEqual([ids[0]]);
  });

  it('refuses an insert beyond MAX_PROFILE_POINTS', () => {
    const many = Array.from({ length: 10_000 }, (_, i): [number, number] => [i, i % 2]);
    const { doc, ids } = build(['draw_polyline', { points: many }]);
    expectNoOp(
      execute(doc, 'edit_vertices', { id: ids[0], ops: [{ op: 'insert', afterIndex: 0, point: [0.5, 5] }] }),
      doc,
      'MAX_PROFILE_POINTS',
    );
  });
});
