/** review-core P2-1..P2-6: degenerate input to offset_2d, explode_polyline, array_linear, arc bounds, the corruption guard and history edits. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { corruptionReason, guardCommand } from '@core/commands/guard';
import { defineCommand, z } from '@core/commands/schema';
import { localBounds } from '@core/geometry/bounds';
import {
  type ArcEntity,
  type CadDocument,
  type Entity,
  type LineEntity,
  type PolylineEntity,
  createEmptyDocument,
} from '@core/model/types';
import { expectNoOp } from '../helpers/expectNoOp';
import { xy } from '../helpers/xy';

const polyline = (points: Array<[number, number]>, closed: boolean): { doc: CadDocument; id: string } => {
  const result = execute(createEmptyDocument(), 'draw_polyline', { points, closed });
  return { doc: result.document, id: result.affected[0] ?? '' };
};

const entity = <K extends Entity['kind']>(doc: CadDocument, id: string, kind: K): Extract<Entity, { kind: K }> => {
  const found = doc.entities[id];
  expect(found?.kind).toBe(kind);
  return found as Extract<Entity, { kind: K }>;
};

describe('P2-1 offset_2d on a polyline with a repeated vertex', () => {
  it('drops the zero-length segment instead of snapping a point back onto the source', () => {
    const { doc, id } = polyline(xy(0, 0, 10, 0, 10, 0, 10, 10), false);
    const result = execute(doc, 'offset_2d', { id, distance: 1 });
    expect(result.affected).toHaveLength(1);
    const offset = entity(result.document, result.affected[0] ?? '', 'polyline') as PolylineEntity;
    expect(offset.points.map(([x, y]) => [Number(x.toFixed(9)), Number(y.toFixed(9))])).toEqual(xy(0, 1, 9, 1, 9, 10));
  });

  it('refuses a polyline whose points all coincide', () => {
    const { doc, id } = polyline(xy(2, 2, 2, 2, 2, 2), false);
    const result = execute(doc, 'offset_2d', { id, distance: 1 });
    expectNoOp(result, doc);
    expect(result.summary).toMatch(/fewer than 2 distinct points/);
  });
});

describe('P2-2 explode_polyline on a closed polyline repeating its first point', () => {
  it('emits no zero-length line and names the skipped segment', () => {
    const { doc, id } = polyline(xy(0, 0, 10, 0, 10, 10, 0, 0), true);
    const result = execute(doc, 'explode_polyline', { id });
    const lines = result.affected.map((lineId) => entity(result.document, lineId, 'line') as LineEntity);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(Math.hypot(line.end[0] - line.start[0], line.end[1] - line.start[1])).toBeGreaterThan(0);
    expect(result.document.entities[id]).toBeUndefined();
    expect(result.summary).toMatch(/Skipped 1 zero-length segment/);
  });

  it('refuses a polyline that has no segment of non-zero length', () => {
    const { doc, id } = polyline(xy(3, 3, 3, 3, 3, 3), false);
    const result = execute(doc, 'explode_polyline', { id });
    expectNoOp(result, doc);
    expect(result.summary).toMatch(/no segment of non-zero length/);
  });
});

describe('P2-3 array_linear with a zero offset', () => {
  it('refuses instead of stacking coincident copies', () => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    const id = box.affected[0] ?? '';
    const result = execute(box.document, 'array_linear', { id, count: 3, offset: [0, 0, 0] });
    expectNoOp(result, box.document);
    expect(result.summary).toMatch(/offset must be non-zero/);
  });

  it('still arrays along a non-zero offset', () => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    const result = execute(box.document, 'array_linear', { id: box.affected[0] ?? '', count: 3, offset: [2, 0, 0] });
    expect(result.affected).toHaveLength(2);
  });
});

describe('P2-4 arc bounds follow the swept angle', () => {
  const arc = (startAngle: number, endAngle: number): ArcEntity => {
    const result = execute(createEmptyDocument(), 'draw_arc', { center: [0, 0], radius: 10, startAngle, endAngle });
    return entity(result.document, result.affected[0] ?? '', 'arc') as ArcEntity;
  };
  it('a quarter arc in the first quadrant spans [0, 10] x [0, 10]', () => {
    const { min, max } = localBounds(arc(0, Math.PI / 2));
    expect([min[0], min[1], max[0], max[1]].map((v) => Number(v.toFixed(9)))).toEqual([0, 0, 10, 10]);
  });
  it('an arc that wraps through 0 includes the +X extreme', () => {
    const { min, max } = localBounds(arc((3 * Math.PI) / 2, Math.PI / 2));
    expect([min[0], min[1], max[0], max[1]].map((v) => Number(v.toFixed(9)))).toEqual([0, -10, 10, 10]);
  });
  it('a full circle keeps the center ± radius box', () => {
    const result = execute(createEmptyDocument(), 'draw_arc', { center: [1, 2], radius: 3 });
    const { min, max } = localBounds(result.document.entities[result.affected[0] ?? ''] as Entity);
    expect([min[0], min[1], max[0], max[1]]).toEqual([-2, -1, 4, 5]);
  });
});

describe('P2-5 the corruption guard', () => {
  it('finds a NaN nested deeper than 8 levels', () => {
    let deep: unknown = { value: Number.NaN };
    for (let level = 0; level < 12; level++) deep = { child: [deep] };
    expect(corruptionReason({ id: 'x', position: [0, 0, 0], tree: deep })).toMatch(/non-finite/);
  });

  it('scans typed arrays and shared subtrees once, and passes a clean entity', () => {
    const shared = { values: new Float64Array([1, 2, 3]) };
    expect(corruptionReason({ id: 'x', position: [0, 0, 0], a: shared, b: shared, raw: new DataView(new ArrayBuffer(4)) })).toBeNull();
    expect(corruptionReason({ id: 'x', position: [0, 0, 0], values: new Float32Array([1, Number.POSITIVE_INFINITY]) })).toMatch(
      /non-finite/,
    );
    expect(corruptionReason({ id: 'x', position: [0, 0, 0], list: [1, null] })).toMatch(/non-finite/);
  });

  it('checks an entity the command rewrote without listing it in affected', () => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    const id = box.affected[0] ?? '';
    const sneaky = defineCommand({
      name: 'test_sneaky_rewrite',
      description: 'Test only: rewrites an entity with NaN but reports nothing affected.',
      params: z.object({}),
      run: (doc) => {
        const target = doc.entities[id] as Entity;
        return {
          document: { ...doc, entities: { ...doc.entities, [id]: { ...target, position: [Number.NaN, 0, 0] } } },
          summary: 'x',
          affected: [],
        };
      },
    });
    const result = guardCommand(sneaky as never).run(box.document, {}, defaultContext());
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('CMD_CORRUPT_RESULT');
    expect(result.document).toBe(box.document);
  });
});

describe('P2-6 an inert history edit next to an unrelated unresolved expression', () => {
  it('is refused: the warning belongs to another step', () => {
    let doc = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document;
    doc = execute(doc, 'set_parameter', { name: 'w', expression: '2' }).document;
    doc = execute(doc, 'insert_step', { name: 'add_box', params: { size: ['=w', 1, 1], position: [5, 0, 0] } }).document;
    doc = execute(doc, 'delete_parameter', { name: 'w' }).document;
    const first = doc.featureHistory[0]?.id ?? '';
    const result = execute(doc, 'edit_step_params', { stepId: first, params: { size: [1, 1, 1], position: ['x', 0, 0] } });
    expectNoOp(result, doc);
    expect(result.summary).toMatch(/changed nothing when replayed/);
  });

  it('is accepted when the edited step itself holds the unresolved expression', () => {
    const doc = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document;
    const first = doc.featureHistory[0]?.id ?? '';
    const result = execute(doc, 'edit_step_params', { stepId: first, params: { size: ['=later', 1, 1] } });
    expect(result.document).not.toBe(doc);
    expect(result.document.featureHistory[0]?.params).toEqual({ size: ['=later', 1, 1] });
  });
});
