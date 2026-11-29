import { describe, it, expect } from 'vitest';
import type { CadDocument, PolylineEntity, SplineEntity, Vec2 } from '@core/model/types';
import { execute } from '@core/commands/registry';
import {
  gripEditOps,
  gripShape,
  segmentMidpoints,
  toDocumentFrame,
  toLocalPoint,
  dragPreviewPoints,
} from '../../src/ui/viewport/2d/vertexGrips';
import { build, pline } from '../helpers/addEntity';

const polyline = (doc: CadDocument, id: string): PolylineEntity => doc.entities[id] as PolylineEntity;

describe('vertex grips geometry', () => {
  it('gripShape: only a sole selected polyline / spline', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4]), pline([0, 0, 1, 0]));
    expect(gripShape({ ...doc, selection: [ids[0]!] })?.id).toBe(ids[0]);
    expect(gripShape({ ...doc, selection: [ids[0]!, ids[1]!] })).toBeNull();
    expect(gripShape({ ...doc, selection: [ids[1]!] })).toBeNull();
    expect(gripShape({ ...doc, selection: [] })).toBeNull();
  });

  it('converts between document and local frames (position + rotation)', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4]));
    const entity = {
      ...polyline(doc, ids[0]!),
      position: [10, 5, 0] as [number, number, number],
      rotation: [0, 0, Math.PI / 2] as [number, number, number],
    };
    const local: Vec2 = [2, 0];
    const world = toDocumentFrame(entity, local);
    expect(world[0]).toBeCloseTo(10);
    expect(world[1]).toBeCloseTo(7);
    const back = toLocalPoint(entity, world);
    expect(back[0]).toBeCloseTo(2);
    expect(back[1]).toBeCloseTo(0);
  });

  it('segmentMidpoints counts the closing segment only when closed; dragPreviewPoints shows the moved / inserted vertex', () => {
    const pts: Vec2[] = [
      [0, 0],
      [2, 0],
      [2, 2],
    ];
    expect(segmentMidpoints(pts, false).map((m) => m.point)).toEqual([
      [1, 0],
      [2, 1],
    ]);
    expect(segmentMidpoints(pts, true)).toHaveLength(3);
    expect(segmentMidpoints(pts, true)[2]).toEqual({ afterIndex: 2, point: [1, 1] });
    expect(segmentMidpoints([], false)).toEqual([]);
    const shape = { points: pts } as unknown as PolylineEntity;
    expect(dragPreviewPoints(shape, { kind: 'move', index: 1, start: [0, 0], point: [0, 0] }, [9, 9])).toEqual([
      [0, 0],
      [9, 9],
      [2, 2],
    ]);
    expect(dragPreviewPoints(shape, { kind: 'insert', afterIndex: 0, start: [0, 0], point: [0, 0] }, [1, 1])).toEqual([
      [0, 0],
      [1, 1],
      [2, 0],
      [2, 2],
    ]);
  });

  it('gripEditOps: a travelled move / insert maps to ops that edit_vertices accepts; no travel moves nothing', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4, 0, 4], { closed: true }));
    const shape = polyline(doc, ids[0]!);
    const move = gripEditOps(shape, { kind: 'move', index: 2, start: [4, 4], point: [4, 4] }, [6, 6], 50);
    expect(move).toEqual([{ op: 'move', index: 2, to: [6, 6] }]);
    expect(gripEditOps(shape, { kind: 'move', index: 2, start: [4, 4], point: [4, 4] }, [4, 4.01], 50)).toBeNull();
    const click = gripEditOps(shape, { kind: 'insert', afterIndex: 3, start: [0, 2], point: [0, 2] }, [0, 2], 50);
    expect(click).toEqual([{ op: 'insert', afterIndex: 3, point: [0, 2] }]);
    const dragged = gripEditOps(shape, { kind: 'insert', afterIndex: 0, start: [2, 0], point: [2, 0] }, [2, -1], 50);
    expect(dragged).toEqual([{ op: 'insert', afterIndex: 0, point: [2, -1] }]);
    expect(gripEditOps(shape, { kind: 'insert', afterIndex: 9, start: [0, 0], point: [0, 0] }, [0, 0], 50)).toBeNull();
    const applied = execute(doc, 'edit_vertices', { id: shape.id, ops: move });
    expect(applied.affected).toEqual([shape.id]);
  });

  it('spline midpoints lie on the rendered Catmull-Rom curve, not on the chord; the insert click lands there', () => {
    const pts: Vec2[] = [
      [0, 0],
      [2, 3],
      [4, 0],
      [6, 3],
    ];
    const [first, second] = segmentMidpoints(pts, false, true);
    expect(first!.point[1]).toBeGreaterThan(1.5);
    expect(second!.point[0]).toBeCloseTo(3, 0);
    expect(segmentMidpoints(pts, true, true)).toHaveLength(4);
    const { doc, ids } = build(['draw_spline', { points: pts, closed: false }]);
    const spline = doc.entities[ids[0]!] as SplineEntity;
    const ops = gripEditOps(spline, { kind: 'insert', afterIndex: 0, start: [0, 0], point: [0, 0] }, [0, 0], 50);
    expect(ops).toEqual([{ op: 'insert', afterIndex: 0, point: first!.point }]);
  });

  it('gripShape refuses a shape tilted out of the XY plane', () => {
    const { doc, ids } = build(pline([0, 0, 4, 0, 4, 4]));
    const tilted = { ...doc.entities[ids[0]!]!, rotation: [0.2, 0, 0] } as PolylineEntity;
    expect(gripShape({ ...doc, entities: { [tilted.id]: tilted }, selection: [tilted.id] })).toBeNull();
  });
});
