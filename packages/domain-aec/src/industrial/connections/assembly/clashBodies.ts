/**
 * Clash source of the assembly connections (FR-S3P-48, S3P-STR-04): the derived plate / angle boxes, group = connection id. A connection is one assembly with its JOINT:
 * its node members (its member, its support and every member whose section lies within NODE_TOLERANCE_MM of its node point) plus, for every other connection of the
 * joint (one sharing a node member, node points no farther apart than that member's section size + the tolerance), that connection and its node members. All of them
 * are in `connectedTo`, so the interference check never reports contact inside a joint, while a pipe, tray, equipment or a member of no joint there still clashes.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { hypot3, scale3, sub3 } from '@lib/vec3';
import type { ExternalBody } from '../../clash/clashSources';
import { envelopeDepth, envelopeWidth } from '../../../steel/profiles';
import { connectionBodies, type ConnectionBody } from './bodies';
import { deriveConnection } from './derive';
import { getSteelConnections, steelConnectionsOf, type SteelConnection } from './model';
import { closestOnAxis, halfExtentAlong, memberGeos, type MemberGeo } from './nodes';

/** A member belongs to a node when its section surface is within this distance of the node point (the add_assembly_connections default tolerance), mm. */
export const NODE_TOLERANCE_MM = 25;

interface Placed {
  readonly connection: SteelConnection;
  readonly bodies: readonly ConnectionBody[];
  readonly point: Vec3;
  readonly members: readonly MemberGeo[];
}

/** The members whose section surface is within NODE_TOLERANCE_MM of `point`, in element order. */
function nodeMembers(geos: ReadonlyMap<string, MemberGeo>, point: Vec3): MemberGeo[] {
  return [...geos.values()].filter((geo) => {
    const { point: axisPoint, distance } = closestOnAxis(geo, point);
    const direction: Vec3 = distance > 1e-9 ? scale3(sub3(point, axisPoint), 1 / distance) : [0, 0, 1];
    return distance - halfExtentAlong(geo, direction) <= NODE_TOLERANCE_MM;
  });
}

/** The other connections of the joint of `placed`: a shared node member and node points within its largest section dimension + the tolerance. */
function jointPartners(placed: Placed, byMember: ReadonlyMap<string, readonly Placed[]>): Placed[] {
  const partners = new Map<string, Placed>();
  for (const geo of placed.members) {
    const reach = Math.max(envelopeWidth(geo.profile), envelopeDepth(geo.profile)) + NODE_TOLERANCE_MM;
    for (const other of byMember.get(geo.id) ?? [])
      if (other.connection.id !== placed.connection.id && hypot3(sub3(other.point, placed.point)) <= reach)
        partners.set(other.connection.id, other);
  }
  return [...partners.values()];
}

export function connectionClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const slice = getSteelConnections(doc);
  if (slice.order.length === 0 || doc.units !== 'mm') return [];
  const geos = memberGeos(doc);
  const placed: Placed[] = steelConnectionsOf(slice).flatMap((connection) => {
    const geo = geos.get(connection.memberId);
    const derived = deriveConnection(geos, connection);
    if (geo === undefined || derived === null) return [];
    const bodies = connectionBodies(connection, geo, derived);
    if (bodies.length === 0) return [];
    const members = [
      ...new Map([geo, derived.node.support, ...nodeMembers(geos, derived.nodeMm)].map((member) => [member.id, member])).values(),
    ];
    return [{ connection, bodies, point: derived.nodeMm, members }];
  });
  const byMember = new Map<string, Placed[]>();
  for (const entry of placed) for (const { id } of entry.members) byMember.set(id, [...(byMember.get(id) ?? []), entry]);
  return placed.flatMap((entry) => {
    const { connection, bodies, members } = entry;
    const partners = jointPartners(entry, byMember);
    const idsOf = (of: readonly MemberGeo[]): string[] => of.map((member) => member.id);
    const connectedTo = [
      ...new Set([...idsOf(members), ...partners.flatMap((partner) => [partner.connection.id, ...idsOf(partner.members)])]),
    ];
    return bodies.map(
      (body): ExternalBody => ({ id: `${connection.id}/${body.part}`, kind: 'solid', box: body.box, group: connection.id, connectedTo }),
    );
  });
}
