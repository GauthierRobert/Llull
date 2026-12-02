/** `connect_members` (FR-S3P-48, S3P-STR-03): frame connections with offsets at member ends, autoconnect by tolerance. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { nextId } from '@lib/id';
import { add3, dot3, hypot3, scale3, sub3 } from '@lib/vec3';
import { refuseConnections } from './codes';
import { FRAME_TYPES, getSteelConnections, steelConnectionsOf, withSteelConnections, type FrameType, type SteelConnection } from './model';
import { endPoint, findNode, halfExtentAlong, memberGeos, type MemberGeo, type Node } from './nodes';
import { connectionRow } from './rows';

/** The end of `geo` after connecting to `node` with `type` and `gapMm`, or a reason it cannot. */
function connectedEnd(
  geo: MemberGeo,
  end: 'start' | 'end',
  node: Node,
  type: FrameType,
  gapMm: number,
  toleranceMm: number,
): Vec3 | string {
  const point = endPoint(geo, end);
  if (type === 'axis_along') return node.axisPoint;
  if (type === 'seated') {
    const baseZ = Math.abs(node.support.d[2]) > 0.9 ? Math.max(node.support.start[2], node.support.end[2]) : node.axisPoint[2];
    const supportTop = baseZ + halfExtentAlong(node.support, [0, 0, 1]);
    const memberHalf = halfExtentAlong(geo, [0, 0, 1]);
    if (supportTop > point[2] + memberHalf + toleranceMm) return 'the support top is above the member end (nothing to sit on)';
    return [point[0], point[1], supportTop + memberHalf + gapMm];
  }
  const outward = scale3(end === 'end' ? geo.d : scale3(geo.d, -1), 1);
  const wanted = -(halfExtentAlong(node.support, outward) + gapMm);
  return add3(point, scale3(outward, wanted - dot3(sub3(point, node.axisPoint), outward)));
}

/**
 * @affects building steel member ends (moved through update_steel_member, composed), plant.steelConnections.connections (one frame record per connected end; an end with a record gets it replaced, same id)
 * @invariant axis_along: the end goes to the support axis; flush / gap: the end moves ALONG ITS OWN AXIS to the support section face + gapMm (flush = gap 0); seated: only the end z changes so the member underside sits on the support top (+ gapMm); a member and its support share a level; ids are step-scoped (`steelcon-<step>.<k>`)
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no member end at a node -> SCN_NO_NODE; every move refused or unsuitable -> SCN_MOVE_REFUSED / SCN_SEAT_UNSUPPORTED (nothing applied)
 */
export const connectMembers = defineCommand({
  name: 'connect_members',
  description:
    'Frame connections with end offsets and autoconnect by tolerance: every member end within toleranceMm of another member section (default 50 mm; memberIds default = every steel member, supportIds limits the supports) is moved to its connected position and recorded. ' +
    'type "axis_along" (default): the end goes to the support axis; "flush": the end meets the support section face (moving along the member\'s own axis); "gap": as flush but gapMm clear of the face; "seated": the member underside sits on the support top (+ gapMm), only the end z changes. ' +
    'Moves go through update_steel_member (base plates, pipe supports and moment connections follow as there). A member end already at its connected position is only recorded. Records are replaced per member end. Mm documents only.',
  params: z.object({
    memberIds: z
      .array(z.string())
      .max(10000)
      .describe('Steel member ids whose ends are connected. Default: every steel member.')
      .optional(),
    supportIds: z.array(z.string()).max(10000).describe('Only these members may be supports. Default: any other member.').optional(),
    type: z.enum(FRAME_TYPES).describe('"axis_along" (default), "flush", "gap" or "seated".').optional(),
    gapMm: z.number().finite().min(0).max(500).describe('Clear gap to the support face (types gap, seated), mm. Default 0.').optional(),
    toleranceMm: z
      .number()
      .finite()
      .min(0)
      .max(1000)
      .describe('A member end connects when within this of the support section surface, mm. Default 50.')
      .optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'connect_members', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const geos = memberGeos(doc);
    if (geos.size === 0) return fail('SCN_NO_MEMBER', 'the document has no steel member');
    const unknown = [...(params.memberIds ?? []), ...(params.supportIds ?? [])].filter((id) => !geos.has(id));
    if (unknown.length > 0) return fail('SCN_MEMBER_UNKNOWN', `no steel member ${unknown.join(', ')}`, unknown, ['memberIds']);
    const type = params.type ?? 'axis_along';
    const [gapMm, tolerance] = [params.gapMm ?? 0, params.toleranceMm ?? 50];
    const only = params.supportIds === undefined ? undefined : new Set(params.supportIds);
    const slice = getSteelConnections(doc);
    const existing = new Map(steelConnectionsOf(slice).map((connection) => [`${connection.memberId}:${connection.end}`, connection]));
    let current: CadDocument = doc;
    const records: SteelConnection[] = [];
    const problems: string[] = [];
    let nodes = 0;
    for (const id of params.memberIds ?? [...geos.keys()]) {
      const geo = geos.get(id) as MemberGeo;
      const moves: Partial<Record<'start' | 'end', Vec3>> = {};
      const pending: SteelConnection[] = [];
      for (const end of ['start', 'end'] as const) {
        const node = findNode(geos, geo, end, tolerance, only);
        if (node === null) continue;
        nodes += 1;
        if (node.support.member.levelId !== geo.member.levelId) {
          problems.push(`${id} ${end}: ${node.support.id} is on another level`);
          continue;
        }
        const target = connectedEnd(geo, end, node, type, gapMm, tolerance);
        if (typeof target === 'string') {
          problems.push(`${id} ${end}: ${target}`);
          continue;
        }
        const from = endPoint(geo, end);
        const moved = sub3(target, from);
        if (hypot3(moved) > 1e-6) moves[end] = [target[0], target[1], target[2] - geo.elevation];
        pending.push({
          id: existing.get(`${id}:${end}`)?.id ?? nextId('steelcon'),
          kind: 'frame',
          memberId: id,
          end,
          supportId: node.support.id,
          nodeMm: target,
          frameType: type,
          gapMm,
          movedByMm: moved,
        });
      }
      if (pending.length === 0) continue;
      if (moves.start !== undefined || moves.end !== undefined) {
        const result = execute(
          current,
          'update_steel_member',
          { memberId: id, ...(moves.start ? { start: moves.start } : {}), ...(moves.end ? { end: moves.end } : {}) },
          ctx,
        );
        if (result.rejected === true || result.affected.length === 0) {
          problems.push(`${id}: ${result.summary}`);
          continue;
        }
        current = result.document;
      }
      appendAll(records, pending);
    }
    if (nodes === 0)
      return fail('SCN_NO_NODE', `no member end lies within ${tolerance} mm of another member`, params.memberIds ?? [], ['toleranceMm']);
    if (records.length === 0)
      return fail(type === 'seated' ? 'SCN_SEAT_UNSUPPORTED' : 'SCN_MOVE_REFUSED', problems.join('; '), params.memberIds ?? []);
    const base = getSteelConnections(current);
    const document = withSteelConnections(current, {
      ...base,
      connections: { ...base.connections, ...Object.fromEntries(records.map((record) => [record.id, record])) },
      order: [...base.order, ...records.filter((record) => !base.order.includes(record.id)).map((record) => record.id)],
    });
    const moved = records.filter((record) => record.movedByMm !== undefined && hypot3(record.movedByMm) > 1e-6).length;
    return {
      document,
      summary: `Connected ${records.length} member end(s) (${type}${type === 'gap' || type === 'seated' ? `, gap ${gapMm} mm` : ''}): ${moved} moved, ${records.length - moved} already in place${problems.length > 0 ? `; not connected: ${problems.join('; ')}` : ''}.`,
      affected: [...new Set([...records.map((record) => record.memberId), ...records.map((record) => record.id)])],
      data: { connections: records.map(connectionRow), problems },
    };
  },
});
