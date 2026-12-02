/** Connected position of a member end against its support for the frame connection types (FR-S3P-48, S3P-STR-03). Shared by `connect_members` and the re-evaluation when the support moves. */

import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3, sub3 } from '@lib/vec3';
import type { FrameType } from './model';
import { endPoint, halfExtentAlong, type MemberGeo, type Node } from './nodes';

const supportBaseZ = (node: Node): number =>
  Math.abs(node.support.d[2]) > 0.9 ? Math.max(node.support.start[2], node.support.end[2]) : node.axisPoint[2];

/**
 * The end of `geo` after connecting to `node`, or why it cannot.
 * - axis_along: the end goes to the support axis;
 * - flush / gap: the end moves ALONG ITS OWN AXIS to the support section face (+ gapMm);
 * - seated: only z changes, the member underside sits on the support top (+ gapMm), refused when the support top is above the end by more than `toleranceMm`;
 * - align: only z changes, the member top of steel meets the support top of steel (+ gapMm below it is not applied: aligned means equal).
 */
export function connectedEnd(
  geo: MemberGeo,
  end: 'start' | 'end',
  node: Node,
  type: FrameType,
  gapMm: number,
  toleranceMm: number,
): Vec3 | string {
  const point = endPoint(geo, end);
  if (type === 'axis_along') return node.axisPoint;
  const supportTop = supportBaseZ(node) + halfExtentAlong(node.support, [0, 0, 1]);
  const memberHalf = halfExtentAlong(geo, [0, 0, 1]);
  if (type === 'align') return [point[0], point[1], supportTop - memberHalf];
  if (type === 'seated') {
    if (supportTop > point[2] + memberHalf + toleranceMm) return 'the support top is above the member end (nothing to sit on)';
    return [point[0], point[1], supportTop + memberHalf + gapMm];
  }
  const outward = end === 'end' ? geo.d : scale3(geo.d, -1);
  const wanted = -(halfExtentAlong(node.support, outward) + gapMm);
  return add3(point, scale3(outward, wanted - dot3(sub3(point, node.axisPoint), outward)));
}
