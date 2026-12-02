/** `split_member` (FR-S3P-48, S3P-STR-15): split a steel member at distances and / or at the nodes where other members frame into it. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { refuseConnections } from './codes';
import { getSteelConnections, steelConnectionsOf, withSteelConnections } from './model';
import { closestOnAxis, halfExtentAlong, memberGeos, type MemberGeo } from './nodes';

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Distances (mm from the start) where another member's END touches the interior of `geo` within `tolerance`. */
function nodeDistances(geos: ReadonlyMap<string, MemberGeo>, geo: MemberGeo, tolerance: number): number[] {
  const found: number[] = [];
  for (const other of geos.values()) {
    if (other.id === geo.id) continue;
    for (const point of [other.start, other.end]) {
      const hit = closestOnAxis(geo, point);
      const along = hit.t * geo.length;
      const direction: Vec3 =
        hit.distance > 1e-9
          ? [(point[0] - hit.point[0]) / hit.distance, (point[1] - hit.point[1]) / hit.distance, (point[2] - hit.point[2]) / hit.distance]
          : [0, 0, 1];
      if (hit.distance - halfExtentAlong(geo, direction) <= tolerance && along > tolerance && along < geo.length - tolerance)
        found.push(along);
    }
  }
  return found;
}

/**
 * @affects building: the member keeps its id and the first piece, new members continue it (same section, role, roll, grade, note); plant.steelConnections records at the old end re-point to the last piece
 * @invariant pieces are collinear and cover the original axis; the end joint of a beam and the base fixity of a column stay at their original end; distances closer than 1 mm collapse; composed from add_steel_member and update_steel_member (ids step-scoped by those commands)
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no valid split point -> SCN_SPLIT_INVALID; a composed command refused -> SCN_MOVE_REFUSED
 */
export const splitMember = defineCommand({
  name: 'split_member',
  description:
    'Split a steel member into collinear pieces: at `at` (distances in mm from its start, 0 < d < length) and / or, with atNodes, at every node where another member END touches its axis (within toleranceMm, default 25, not within that of its ends). ' +
    "The original keeps its id and the first piece; each further piece is a new member with the same section, role, roll, grade and note. A beam's end joint and a column's base fixity stay with the end they belong to; connection records at the old end move to the last piece. Mm documents only.",
  params: z.object({
    memberId: z.string().describe('Steel member id.'),
    at: z.array(z.number().finite()).max(1000).describe('Split distances from the member start, mm.').optional(),
    atNodes: z.boolean().describe('Also split where other members end on this member. Default false.').optional(),
    toleranceMm: z.number().finite().min(0).max(1000).describe('Node tolerance, mm. Default 25.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'split_member', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const geos = memberGeos(doc);
    const geo = geos.get(params.memberId);
    if (geo === undefined) return fail('SCN_MEMBER_UNKNOWN', `no steel member ${params.memberId}`, [params.memberId], ['memberId']);
    const raw = [...(params.at ?? []), ...(params.atNodes === true ? nodeDistances(geos, geo, params.toleranceMm ?? 25) : [])];
    const cuts = raw
      .filter((distance) => distance > 0 && distance < geo.length)
      .sort((a, b) => a - b)
      .filter((distance, index, all) => index === 0 || distance - (all[index - 1] as number) >= 1);
    if (cuts.length === 0) return fail('SCN_SPLIT_INVALID', 'no split distance inside the member', [params.memberId], ['at']);
    const { member } = geo;
    const points: Vec3[] = [member.start, ...cuts.map((distance) => lerp(member.start, member.end, distance / geo.length)), member.end];
    let current: CadDocument = doc;
    const ids: string[] = [];
    for (let index = 1; index < points.length - 1; index++) {
      const last = index === points.length - 2;
      const result = execute(
        current,
        'add_steel_member',
        {
          profile: member.profile,
          start: points[index],
          end: points[index + 1],
          role: member.role,
          roll: member.roll,
          levelId: member.levelId,
          material: member.material,
          ...(member.note === undefined ? {} : { note: member.note }),
          ...(last && member.endJoint !== undefined ? { endJoint: member.endJoint } : {}),
        },
        ctx,
      );
      const id = result.rejected === true ? undefined : result.affected[0];
      if (id === undefined) return fail('SCN_MOVE_REFUSED', result.summary, [params.memberId]);
      current = result.document;
      ids.push(id);
    }
    const shorten = execute(
      current,
      'update_steel_member',
      {
        memberId: params.memberId,
        end: points[1],
        ...(member.role === 'beam' && member.endJoint !== undefined ? { endJoint: 'pinned' } : {}),
      },
      ctx,
    );
    if (shorten.rejected === true || shorten.affected.length === 0) return fail('SCN_MOVE_REFUSED', shorten.summary, [params.memberId]);
    const slice = getSteelConnections(shorten.document);
    const lastId = ids[ids.length - 1] as string;
    const moved = steelConnectionsOf(slice).filter((connection) => connection.memberId === params.memberId && connection.end === 'end');
    const document =
      moved.length === 0
        ? shorten.document
        : withSteelConnections(shorten.document, {
            ...slice,
            connections: {
              ...slice.connections,
              ...Object.fromEntries(moved.map((connection) => [connection.id, { ...connection, memberId: lastId }])),
            },
          });
    return {
      document,
      summary: `Split ${member.role} ${member.mark} (${params.memberId}) into ${points.length - 1} piece(s) at ${cuts.map((distance) => `${Math.round(distance * 1000) / 1000}`).join(', ')} mm: ${[params.memberId, ...ids].join(', ')}${moved.length > 0 ? `; ${moved.length} connection record(s) moved to ${lastId}` : ''}.`,
      affected: [params.memberId, ...ids],
      data: { pieces: [params.memberId, ...ids], cutsMm: cuts },
    };
  },
});
