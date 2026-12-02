import type { CadDocument, PolylineEntity, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { lineIntersection } from '../../lib/polygon';
import { pointsExtent } from '../../lib/extent';
import { add2, len2, normalize2, perp2, scale2, sub2 } from '../../lib/vec2';
import { noop } from '../noop';
import { entityOfKind } from '../entity/entityOfKind';

/** The polyline entity `id`, or the no-op result naming `command` when it is missing or another kind. */
export function resolvePolyline(doc: CadDocument, command: string, id: string): PolylineEntity | CommandResult {
  const found = entityOfKind(doc, id, ['polyline']);
  return typeof found === 'string' ? noop(doc, `${command}: ${found}.`) : found;
}

/** Segment p→q offset by `distance` (positive = left of travel). */
export function offsetSegment(p: Vec2, q: Vec2, distance: number): [Vec2, Vec2] {
  const shift = scale2(normalize2(perp2(sub2(q, p))), distance);
  return [add2(p, shift), add2(q, shift)];
}

/** Miter point of consecutive offset segments [a0,a1], [b0,b1] (their lines' intersection); a1 (butt join) when parallel. */
export function miterJoin(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): Vec2 {
  return lineIntersection(a0, a1, b0, b1) ?? a1;
}

/** Two points closer than this fraction of the polyline's extent (at least 1e-9 absolute) are the same vertex. */
const COINCIDENT_RELATIVE = 1e-9;

/** Coincidence tolerance of `points`: 1e-9 of their bounding-box diagonal, never below 1e-9. */
export function coincidenceTolerance(points: readonly Vec2[]): number {
  if (points.length === 0) return COINCIDENT_RELATIVE;
  const { minX, minY, maxX, maxY } = pointsExtent(points);
  return COINCIDENT_RELATIVE * Math.max(1, Math.hypot(maxX - minX, maxY - minY));
}

/** `points` without consecutive repeats (a closed ring also drops a last point repeating the first), within `coincidenceTolerance`. */
export function distinctVertices(points: readonly Vec2[], closed: boolean): Vec2[] {
  const tolerance = coincidenceTolerance(points);
  const kept: Vec2[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (last === undefined || len2(sub2(point, last)) > tolerance) kept.push(point);
  }
  const first = kept[0];
  const last = kept[kept.length - 1];
  if (closed && kept.length > 1 && first !== undefined && last !== undefined && len2(sub2(last, first)) <= tolerance) kept.pop();
  return kept;
}
