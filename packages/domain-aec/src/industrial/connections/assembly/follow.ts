/** Re-evaluation of the frame connections when their support moved (FR-S3P-48, S3P-STR-03): the member end goes back to its connected position. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { SteelMemberElement } from '@aec/building/types';
import { hypot3, sub3 } from '@lib/vec3';
import { getBuilding, withElement } from '../../../building/model';
import { regenerateBuilding } from '../../../building/evaluate/evaluateElements';
import { connectedEnd } from './frameEnd';
import { getSteelConnections, steelConnectionsOf } from './model';
import { endPoint, memberGeos, nodeAgainst } from './nodes';

/** Default tolerance of a re-evaluated seated connection, mm (the support may have moved below the end). */
const SEAT_TOLERANCE_MM = 1e6;

/**
 * `next` with the ends of the members of frame connections whose support element changed since `previous` moved to their connected position, and the member ids moved.
 * @invariant a second pass finds every end in place (moves under 1e-6 mm are not applied); a member that was moved itself (its support did not change) is not pulled back
 */
export function followFrameConnections(previous: CadDocument, next: CadDocument): { document: CadDocument; moved: string[] } {
  const frames = steelConnectionsOf(getSteelConnections(next)).filter((connection) => connection.kind === 'frame');
  const [before, after] = [getBuilding(previous).elements, getBuilding(next).elements];
  const same = (id: string): boolean => before[id] === after[id] || JSON.stringify(before[id]) === JSON.stringify(after[id]);
  const changed = frames.filter((connection) => !same(connection.supportId));
  if (changed.length === 0) return { document: next, moved: [] };
  const geos = memberGeos(next);
  const edits = new Map<string, Partial<Record<'start' | 'end', Vec3>>>();
  for (const connection of changed) {
    const geo = geos.get(connection.memberId);
    const support = geos.get(connection.supportId);
    if (geo === undefined || support === undefined || geo.member.levelId !== support.member.levelId) continue;
    const target = connectedEnd(
      geo,
      connection.end,
      nodeAgainst(geo, connection.end, support),
      connection.frameType ?? 'axis_along',
      connection.gapMm ?? 0,
      SEAT_TOLERANCE_MM,
    );
    if (typeof target === 'string' || hypot3(sub3(target, endPoint(geo, connection.end))) < 1e-6) continue;
    edits.set(connection.memberId, {
      ...edits.get(connection.memberId),
      [connection.end]: [target[0], target[1], target[2] - geo.elevation],
    });
  }
  if (edits.size === 0) return { document: next, moved: [] };
  let building = getBuilding(next);
  for (const [id, edit] of edits) {
    const member = building.elements[id] as SteelMemberElement;
    building = withElement(building, {
      ...member,
      ...(edit.start === undefined ? {} : { start: edit.start }),
      ...(edit.end === undefined ? {} : { end: edit.end }),
    });
  }
  return { document: regenerateBuilding(next, building), moved: [...edits.keys()] };
}
