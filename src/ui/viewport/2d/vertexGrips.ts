// Pure geometry of the 2D vertex grips of a selected polyline / spline: frame conversion, midpoints, and the edit_vertices ops a gesture maps to.

import * as THREE from 'three';
import type { CadDocument, PolylineEntity, SplineEntity, Vec2 } from '@core/model/types';

type GripShape = PolylineEntity | SplineEntity;

/** Pointer travel (px) below which a grip press is a click, not a drag. */
const GRIP_DRAG_MIN_PX = 3;

/** The sole selected entity when it is a polyline or spline lying in the XY plane (rotation about Z only), else null. */
export function gripShape(document: CadDocument): GripShape | null {
  const [only, ...rest] = document.selection;
  if (only === undefined || rest.length > 0) return null;
  const entity = document.entities[only];
  if (entity?.kind !== 'polyline' && entity?.kind !== 'spline') return null;
  const [tiltX = 0, tiltY = 0] = entity.rotation ?? [];
  return tiltX === 0 && tiltY === 0 ? entity : null;
}

/** `point` (document frame) in the entity's local work-plane frame (position, then rotation about Z). */
export function toLocalPoint(entity: GripShape, point: Vec2): Vec2 {
  const angle = entity.rotation?.[2] ?? 0;
  const dx = point[0] - entity.position[0];
  const dy = point[1] - entity.position[1];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [dx * cos + dy * sin, -dx * sin + dy * cos];
}

/** `point` (entity local frame) in the document frame. */
export function toDocumentFrame(entity: GripShape, point: Vec2): Vec2 {
  const angle = entity.rotation?.[2] ?? 0;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [entity.position[0] + point[0] * cos - point[1] * sin, entity.position[1] + point[0] * sin + point[1] * cos];
}

interface SegmentMidpoint {
  /** Vertex the new one would follow (`edit_vertices` insert `afterIndex`). */
  readonly afterIndex: number;
  /** Chord midpoint, local frame. */
  readonly point: Vec2;
}

/** Midpoint of every segment (closed shapes include the closing one); `curved` = the point on the Catmull-Rom curve the spline renders, not the chord. */
export function segmentMidpoints(points: ReadonlyArray<Vec2>, closed: boolean, curved = false): SegmentMidpoint[] {
  const count = closed ? points.length : points.length - 1;
  const curve =
    curved && points.length >= 2
      ? new THREE.CatmullRomCurve3(
          points.map(([x, y]) => new THREE.Vector3(x, y, 0)),
          closed,
          'centripetal',
        )
      : null;
  return Array.from({ length: Math.max(count, 0) }, (_, afterIndex): SegmentMidpoint => {
    if (curve !== null) {
      const on = curve.getPoint((afterIndex + 0.5) / count);
      return { afterIndex, point: [on.x, on.y] };
    }
    const a = points[afterIndex] as Vec2;
    const b = points[(afterIndex + 1) % points.length] as Vec2;
    return { afterIndex, point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  });
}

/** `points` with vertex `index` replaced (the live drag preview). */
function withVertexAt(points: ReadonlyArray<Vec2>, index: number, point: Vec2): Vec2[] {
  return points.map((p, i) => (i === index ? point : p));
}

/** A grip drag in progress; `start` / `point` are document-frame positions. */
export type GripDrag =
  | { kind: 'move'; index: number; start: Vec2; point: Vec2 }
  | { kind: 'insert'; afterIndex: number; start: Vec2; point: Vec2 };

export type GripEditOp = { op: 'move'; index: number; to: Vec2 } | { op: 'insert'; afterIndex: number; point: Vec2 };

/**
 * The `edit_vertices` ops a released drag stands for: a move needs real travel; an insert without travel lands on the segment midpoint.
 * @failure move with no travel / insert past the last segment -> null
 */
export function gripEditOps(shape: GripShape, drag: GripDrag, end: Vec2, zoom: number): GripEditOp[] | null {
  const travelled = Math.hypot(end[0] - drag.start[0], end[1] - drag.start[1]) * zoom >= GRIP_DRAG_MIN_PX;
  const target = toLocalPoint(shape, end);
  if (drag.kind === 'move') return travelled ? [{ op: 'move', index: drag.index, to: target }] : null;
  const mid = segmentMidpoints(shape.points, shape.closed, shape.kind === 'spline')[drag.afterIndex]?.point;
  const point = travelled ? target : mid;
  return point === undefined ? null : [{ op: 'insert', afterIndex: drag.afterIndex, point }];
}

/** Vertex list the drag shows: the moved vertex, or the inserted one, at the local point `at`. */
export function dragPreviewPoints(shape: GripShape, drag: GripDrag, at: Vec2): Vec2[] {
  return drag.kind === 'move'
    ? withVertexAt(shape.points, drag.index, at)
    : [...shape.points.slice(0, drag.afterIndex + 1), at, ...shape.points.slice(drag.afterIndex + 1)];
}
