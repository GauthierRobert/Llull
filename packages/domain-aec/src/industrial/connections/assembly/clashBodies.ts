/**
 * Clash source of the assembly connections (FR-S3P-48, S3P-STR-04): the derived plate / angle boxes, group = connection id. A connection is one assembly with its JOINT:
 * its node members (its member, its support and every member whose section surface is within NODE_TOLERANCE_MM of its node point) plus, for every other connection of the
 * joint, that connection and its node members. Two connections are in one joint when they share a node member and their node points are, along that member's axis, no
 * farther apart than the half sections of their own (framing) members along that axis + the tolerance. All of them are in `connectedTo`.
 * @invariant contact inside a joint is never reported (plates of one joint against each other included: the nominal boxes of the auto-detailer overlap at every node; a
 * plate-against-plate detailing check belongs to the fabrication model); a pipe, tray, equipment or a member of no joint there still clashes with the parts
 * @invariant near-linear in connections + members: node members come from a uniform grid of the members' inflated boxes, never from a scan of every member
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { dot3, scale3, sub3 } from '@lib/vec3';
import type { ExternalBody } from '../../clash/clashSources';
import { envelopeDepth, envelopeWidth } from '../../../steel/profiles';
import { connectionBodies, type ConnectionBody } from './bodies';
import { deriveConnection } from './derive';
import { getSteelConnections, steelConnectionsOf, type SteelConnection } from './model';
import { closestOnAxis, halfExtentAlong, memberGeos, type MemberGeo } from './nodes';

/** A member belongs to a node when its section surface is within this distance of the node point (as the add_assembly_connections default tolerance), mm. */
const NODE_TOLERANCE_MM = 25;
/** Edge of a grid cell of the member lookup, mm. */
const CELL_MM = 2000;

interface Placed {
  readonly connection: SteelConnection;
  /** The connected (framing) member. */
  readonly framing: MemberGeo;
  readonly bodies: readonly ConnectionBody[];
  readonly point: Vec3;
  readonly members: readonly MemberGeo[];
}

const cellOf = (value: number): number => Math.floor(value / CELL_MM);
const cellKey = (i: number, j: number, k: number): string => `${i},${j},${k}`;

/** The members by grid cell: each member in every cell its box, inflated by its half section + the tolerance, touches. */
function memberGrid(geos: ReadonlyMap<string, MemberGeo>): Map<string, MemberGeo[]> {
  const grid = new Map<string, MemberGeo[]>();
  for (const geo of geos.values()) {
    const pad = (envelopeWidth(geo.profile) + envelopeDepth(geo.profile)) / 2 + NODE_TOLERANCE_MM;
    const [sx, sy, sz] = geo.start;
    const [ex, ey, ez] = geo.end;
    for (let i = cellOf(Math.min(sx, ex) - pad); i <= cellOf(Math.max(sx, ex) + pad); i++)
      for (let j = cellOf(Math.min(sy, ey) - pad); j <= cellOf(Math.max(sy, ey) + pad); j++)
        for (let k = cellOf(Math.min(sz, ez) - pad); k <= cellOf(Math.max(sz, ez) + pad); k++) {
          const key = cellKey(i, j, k);
          const cell = grid.get(key);
          if (cell === undefined) grid.set(key, [geo]);
          else cell.push(geo);
        }
  }
  return grid;
}

/** The members whose section surface is within NODE_TOLERANCE_MM of `point`, in element order. */
function nodeMembers(grid: ReadonlyMap<string, readonly MemberGeo[]>, point: Vec3): readonly MemberGeo[] {
  const cell = grid.get(cellKey(cellOf(point[0]), cellOf(point[1]), cellOf(point[2]))) ?? [];
  return cell.filter((geo) => {
    const { point: axisPoint, distance } = closestOnAxis(geo, point);
    const direction: Vec3 = distance > 1e-9 ? scale3(sub3(point, axisPoint), 1 / distance) : [0, 0, 1];
    return distance - halfExtentAlong(geo, direction) <= NODE_TOLERANCE_MM;
  });
}

/** Whether `a` and `b`, sharing node member `shared`, are one joint: node points apart along its axis by at most their framing half sections + the tolerance. */
const sameJoint = (a: Placed, b: Placed, shared: MemberGeo): boolean =>
  Math.abs(dot3(sub3(a.point, b.point), shared.d)) <=
  halfExtentAlong(a.framing, shared.d) + halfExtentAlong(b.framing, shared.d) + NODE_TOLERANCE_MM;

/** The other connections of the joint of `placed`. */
function jointPartners(placed: Placed, byMember: ReadonlyMap<string, readonly Placed[]>): Placed[] {
  const partners = new Map<string, Placed>();
  for (const shared of placed.members)
    for (const other of byMember.get(shared.id) ?? [])
      if (other.connection.id !== placed.connection.id && sameJoint(placed, other, shared)) partners.set(other.connection.id, other);
  return [...partners.values()];
}

export function connectionClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const slice = getSteelConnections(doc);
  if (slice.order.length === 0 || doc.units !== 'mm') return [];
  const geos = memberGeos(doc);
  const grid = memberGrid(geos);
  const placed: Placed[] = steelConnectionsOf(slice).flatMap((connection) => {
    const framing = geos.get(connection.memberId);
    const derived = deriveConnection(geos, connection);
    if (framing === undefined || derived === null) return [];
    const bodies = connectionBodies(connection, framing, derived);
    if (bodies.length === 0) return [];
    const near = [framing, derived.node.support, ...nodeMembers(grid, derived.nodeMm)];
    const members = [...new Map(near.map((member) => [member.id, member])).values()];
    return [{ connection, framing, bodies, point: derived.nodeMm, members }];
  });
  const byMember = new Map<string, Placed[]>();
  for (const entry of placed)
    for (const { id } of entry.members) {
      const list = byMember.get(id);
      if (list === undefined) byMember.set(id, [entry]);
      else list.push(entry);
    }
  const idsOf = (of: readonly MemberGeo[]): string[] => of.map((member) => member.id);
  return placed.flatMap((entry) => {
    const { connection, bodies, members } = entry;
    const partners = jointPartners(entry, byMember);
    const connectedTo = [
      ...new Set([...idsOf(members), ...partners.flatMap((partner) => [partner.connection.id, ...idsOf(partner.members)])]),
    ];
    return bodies.map(
      (body): ExternalBody => ({ id: `${connection.id}/${body.part}`, kind: 'solid', box: body.box, group: connection.id, connectedTo }),
    );
  });
}
