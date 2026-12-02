import { describe, it, expect } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { build, pline } from '../helpers/addEntity';

const lineEnd = (doc: CadDocument, id: string): number[] => (doc.entities[id] as unknown as { end: number[] }).end;
type Results = { results: Array<{ id: string; applied: boolean }>; applied: number; refused: number };

describe('multi-pick modify commands', () => {
  // two horizontal lines crossing the boundary x=5 (one reaches it), one parallel to it
  const scene = (): ReturnType<typeof build> => build(pline([5, -5, 5, 5]), pline([0, 0, 4, 0]), pline([0, 2, 8, 2]), pline([6, -3, 6, 3]));

  it('extend applies to every target in one call and reports per-target results', () => {
    const { doc, ids } = scene();
    const [boundary, a, b] = ids as [string, string, string];
    const r = execute(doc, 'extend', { ids: [a, b], boundaryId: boundary });
    expect(r.affected).toEqual([a, b]);
    expect(lineEnd(r.document, a)).toEqual([5, 0]);
    expect((r.data as Results).results.map((x) => x.applied)).toEqual([true, true]);
    expectPure(doc, () => execute(doc, 'extend', { ids: [a, b], boundaryId: boundary }));
  });

  it('partial success: a refused target is skipped and named, the others apply (trim)', () => {
    const { doc, ids } = scene();
    const [boundary, a, b, parallel] = ids as [string, string, string, string];
    // a ends at x=4 (does not reach 5): refused by trim; b crosses it: trimmed; parallel line never intersects
    const r = execute(doc, 'trim', { id: a, ids: [b, parallel, 'ghost'], boundaryId: boundary });
    expect(r.affected).toEqual([b]);
    expect(r.summary).toContain('applied 1 of 4 targets');
    expect(r.summary).toContain('ghost');
    expect(r.summary).toContain(a);
    expect(r.data).toMatchObject({ applied: 1, refused: 3 });
  });

  it('all targets refused -> unchanged document', () => {
    const { doc, ids } = scene();
    const r = execute(doc, 'trim', { ids: [ids[1], ids[3]], boundaryId: ids[0] });
    expectNoOp(r, doc, 'all 2 targets refused');
  });

  it('no target -> no-op naming the missing params; duplicates collapse; single id keeps its summary', () => {
    const { doc, ids } = scene();
    expectNoOp(execute(doc, 'extend', { boundaryId: ids[0] }), doc, 'give id or ids');
    const r = execute(doc, 'extend', { id: ids[1], ids: [ids[1]], boundaryId: ids[0] });
    expect(r.affected).toEqual([ids[1]]);
    expect(r.summary).toMatch(/^Extended line/);
  });

  it('offset_2d offsets several entities with the same distance, one new entity each', () => {
    const { doc, ids } = build(
      pline([0, 0, 4, 0]),
      ['draw_arc', { center: [0, 0], radius: 5 }],
      ['draw_arc', { center: [0, 0], radius: 1 }],
    );
    const r = execute(doc, 'offset_2d', { ids, distance: -2 });
    // line offsets; radius-5 circle shrinks to 3; radius-1 circle would be negative -> refused
    expect(r.affected).toHaveLength(2);
    expect(r.document.order).toHaveLength(doc.order.length + 2);
    expect(new Set(r.affected).size).toBe(2);
    expect(r.summary).toContain('applied 2 of 3');
    expect(r.data).toMatchObject({ applied: 2, refused: 1 });
    expectPure(doc, () => execute(doc, 'offset_2d', { ids, distance: -2 }));
  });

  it('offset_2d with ids all refused is a no-op', () => {
    const { doc } = build(pline([0, 0, 4, 0]));
    expectNoOp(execute(doc, 'offset_2d', { ids: ['a', 'b'], distance: 1 }), doc, 'all 2 targets refused');
  });

  it('offset_2d distances: per-target signed distances; length mismatch is refused; a 0 entry refuses that target only', () => {
    const { doc, ids } = build(pline([0, 0, 10, 0]), pline([10, 2, 0, 2]));
    const ok = execute(doc, 'offset_2d', { ids, distances: [3, -3], distance: 1 });
    const ys = ok.affected.map((id) => (ok.document.entities[id] as unknown as { start: number[] }).start[1]);
    expect(ys).toEqual([3, 5]);
    expectNoOp(execute(doc, 'offset_2d', { ids, distances: [3], distance: 1 }), doc, 'lengths must match');
    expectNoOp(execute(doc, 'offset_2d', { ids }), doc, 'give distance');
    expect(execute(doc, 'offset_2d', { ids, distances: [1, 1] }).affected).toHaveLength(2);
    const partial = execute(doc, 'offset_2d', { ids, distances: [0, 2], distance: 1 });
    expect(partial.affected).toHaveLength(1);
    expect(partial.summary).toContain('applied 1 of 2');
  });

  it('offset_2d offsets a closed polyline (miter joins at every corner) and refuses a one-point polyline', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4, 0, 4], { closed: true }));
    const r = execute(doc, 'offset_2d', { id: ids[0], distance: 1 });
    const pts = r.document.entities[r.affected[0]!] as unknown as { points: number[][]; closed: boolean };
    expect(pts.closed).toBe(true);
    expect(pts.points).toHaveLength(4);
    const lone = { ...doc, entities: { ...doc.entities, [ids[0]!]: { ...doc.entities[ids[0]!]!, points: [[0, 0]] } } } as CadDocument;
    expectNoOp(execute(lone, 'offset_2d', { id: ids[0], distance: 1 }), lone, 'fewer than 2 distinct points');
  });
});
