import type { CadDocument, LineEntity, Vec2, Vec3 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { lerp2, len2, sub2 } from '../../lib/vec2';
import { lineIntersectionParams } from '../../lib/polygon';
import { applyEulerXYZ, inverseEulerXYZ } from '../../lib/eulerRotation';
import { add3, sub3 } from '../../lib/vec3';
import { JOINT_TOLERANCE } from '../../geometry/curveSegments';
import { entityOfKind } from '../entity/entityOfKind';
import { changed, noop } from '../noop';
import { replaceEntity } from '../entity/entityOps';
import { applyToTargets, pickTargets, targetParams } from './batch';

/** `line` with its endpoint nearer to `point` moved onto `point` (a tie moves the start). */
function withNearerEndpointAt(line: LineEntity, point: Vec2): LineEntity {
  return len2(sub2(point, line.start)) <= len2(sub2(point, line.end)) ? { ...line, start: point } : { ...line, end: point };
}

const ORIGIN: Vec3 = [0, 0, 0];

/** `boundary`'s endpoints in `line`'s local plane coordinates, or null when the boundary does not lie in that plane. */
function boundaryInLineFrame(line: LineEntity, boundary: LineEntity): readonly [Vec2, Vec2] | null {
  const local = ([x, y]: Vec2): Vec3 => {
    const placed = add3(applyEulerXYZ([x, y, 0], ORIGIN, boundary.rotation), boundary.position);
    return inverseEulerXYZ(sub3(placed, line.position), line.rotation);
  };
  const start = local(boundary.start);
  const end = local(boundary.end);
  if (Math.abs(start[2]) > JOINT_TOLERANCE || Math.abs(end[2]) > JOINT_TOLERANCE) return null;
  return [
    [start[0], start[1]],
    [end[0], end[1]],
  ];
}

/**
 * `id` with its endpoint nearer to the intersection with `boundaryId` (infinite lines) moved onto it;
 * `trim` additionally requires the intersection to lie on both segments, `extend` does not. The boundary is mapped into the line's own
 * frame (position + rotation), so both are intersected where they are drawn.
 */
function moveEndpointToBoundary(doc: CadDocument, command: 'trim' | 'extend', id: string, boundaryId: string): CommandResult {
  if (id === boundaryId) return noop(doc, `${command}: id and boundaryId must be different entities.`);
  const line = entityOfKind(doc, id, ['line']);
  if (typeof line === 'string') return noop(doc, `${command}: ${line}.`);
  const boundary = entityOfKind(doc, boundaryId, ['line']);
  if (typeof boundary === 'string') return noop(doc, `${command}: boundary ${boundary}.`);
  const edge = boundaryInLineFrame(line, boundary);
  if (edge === null) return noop(doc, `${command}: boundary ${boundaryId} is not in the plane of line ${id} — no intersection.`);
  const hit = lineIntersectionParams(line.start, line.end, edge[0], edge[1]);
  if (hit === null) return noop(doc, `${command}: lines ${id} and ${boundaryId} are parallel — no intersection.`);
  if (command === 'trim' && (hit.t < -1e-9 || hit.t > 1 + 1e-9 || hit.u < -1e-9 || hit.u > 1 + 1e-9))
    return noop(doc, `${command}: intersection of ${id} and ${boundaryId} is outside segment bounds.`);
  const point = lerp2(line.start, line.end, hit.t);
  const moved = withNearerEndpointAt(line, point);
  if (len2(sub2(moved.start, line.start)) + len2(sub2(moved.end, line.end)) <= JOINT_TOLERANCE)
    return noop(doc, `${command}: line ${id} already ends at ${boundaryId} — no-op.`);
  const done = command === 'trim' ? `Trimmed line ${id} to intersection with ${boundaryId}` : `Extended line ${id} to meet ${boundaryId}`;
  return changed(replaceEntity(doc, moved), `${done} at [${point[0].toFixed(3)}, ${point[1].toFixed(3)}].`, [id]);
}

/**
 * @affects updates 1..N line entities (for each target, the endpoint closer to the intersection moves to the intersection)
 * @invariant boundary and every target must be kind:'line'; targets are applied in order in one step (multi-pick: partial success)
 * @invariant the boundary is intersected where it is drawn: mapped into the target's frame (position + rotation)
 * @failure no target / missing id / wrong kind / boundary off the target's plane / no intersection / already at it -> that target refused (all refused -> no-op, affected:[])
 */
export const trim = defineCommand({
  name: 'trim',
  description:
    'Shorten a line entity so it ends exactly at its intersection with a boundary line. ' +
    'Boundary and targets must be line entities; pass one target in id or several in ids (multi-pick, applied in order in one step, refused ones skipped and named in the summary and data.results). ' +
    'The endpoint of each target that is closer to the intersection is moved to the intersection point ' +
    '(the shorter side is trimmed; the longer side is preserved). ' +
    "Both lines are taken where they are drawn (position and rotation), so the boundary must lie in the target line's plane. " +
    "No-op if either entity is not a line, the boundary is off the target's plane, they do not intersect within segment bounds, the target already ends there, or if the entities are the same.",
  params: z.object({ ...targetParams('trim'), boundaryId: z.string().describe('Id of the line entity that acts as the trim boundary.') }),
  run: (doc, { id, ids, boundaryId }): CommandResult =>
    applyToTargets(doc, 'trim', pickTargets(id, ids), (current, target) => moveEndpointToBoundary(current, 'trim', target, boundaryId)),
});

/**
 * @affects updates 1..N line entities (for each target, the endpoint closer to the boundary is extended)
 * @invariant boundary and every target must be kind:'line'; targets are applied in order in one step (multi-pick: partial success)
 * @invariant the boundary is intersected where it is drawn: mapped into the target's frame (position + rotation)
 * @failure no target / missing id / wrong kind / boundary off the target's plane / parallel lines / already at it -> that target refused (all refused -> no-op, affected:[])
 */
export const extend = defineCommand({
  name: 'extend',
  description:
    'Lengthen a line entity so one of its endpoints meets the infinite extension of a boundary line. ' +
    'Boundary and targets must be line entities; pass one target in id or several in ids (multi-pick, applied in order in one step, refused ones skipped and named in the summary and data.results). ' +
    'The endpoint of each target that is closer to the intersection with the boundary (extended if necessary) ' +
    "is moved to that intersection point. Both lines are taken where they are drawn (position and rotation), so the boundary must lie in the target line's plane. " +
    "No-op if lines are parallel, the boundary is off the target's plane, the target already ends there, entities are missing or not lines, or id === boundaryId.",
  params: z.object({
    ...targetParams('extend'),
    boundaryId: z.string().describe('Id of the line entity that acts as the extend boundary.'),
  }),
  run: (doc, { id, ids, boundaryId }): CommandResult =>
    applyToTargets(doc, 'extend', pickTargets(id, ids), (current, target) => moveEndpointToBoundary(current, 'extend', target, boundaryId)),
});
