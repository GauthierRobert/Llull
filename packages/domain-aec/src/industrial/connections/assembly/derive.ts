/** Derivation of a connection from its inputs and the members' CURRENT geometry (L8): node, cope, plate / angle / bolt quantities. Nothing derived is stored. */

import type { Vec3 } from '@core/model/vectors';
import { halfExtentAlong, endPoint, nodeAgainst, type MemberGeo, type Node } from './nodes';
import type { ConnectionDetail, CopeCut, SteelConnection } from './model';
import { DEFAULT_BOLT_DIAMETER_MM, FLUSH_TOLERANCE_MM, copeFor, sizeConnection } from './rules';

export interface DerivedConnection {
  /** The member end in world mm now. */
  readonly nodeMm: Vec3;
  readonly node: Node;
  readonly cope: CopeCut | null;
  /** Assembly connections only. */
  readonly detail: ConnectionDetail | null;
}

/** Whether the supported end top is flush with the support top (a cope is needed): both near horizontal, tops within the tolerance. */
export function isFlush(geo: MemberGeo, end: 'start' | 'end', node: Node): boolean {
  if (Math.abs(node.support.d[2]) >= 0.5 || Math.abs(geo.d[2]) >= 0.5) return false;
  const top = (g: MemberGeo, z: number): number => z + halfExtentAlong(g, [0, 0, 1]);
  return Math.abs(top(geo, endPoint(geo, end)[2]) - top(node.support, node.axisPoint[2])) <= FLUSH_TOLERANCE_MM;
}

/** The derived data of `connection`, or null when its member or support no longer has a section / axis. */
export function deriveConnection(geos: ReadonlyMap<string, MemberGeo>, connection: SteelConnection): DerivedConnection | null {
  const geo = geos.get(connection.memberId);
  const support = geos.get(connection.supportId);
  if (geo === undefined || support === undefined) return null;
  const node = nodeAgainst(geo, connection.end, support);
  if (connection.kind === 'frame') return { nodeMm: endPoint(geo, connection.end), node, cope: null, detail: null };
  const wantsCope = (connection.kind === 'shear_clip' || connection.kind === 'fin_plate') && connection.cope !== false;
  const cope = wantsCope && isFlush(geo, connection.end, node) ? copeFor(geo.profile, support.profile) : null;
  return {
    nodeMm: endPoint(geo, connection.end),
    node,
    cope,
    detail: sizeConnection(connection.kind, geo.profile, connection.boltDiameterMm ?? DEFAULT_BOLT_DIAMETER_MM, cope),
  };
}

/** Unit direction pointing out of the member at the connected end. */
export const outwardOf = (geo: MemberGeo, end: 'start' | 'end'): Vec3 => (end === 'end' ? geo.d : [-geo.d[0], -geo.d[1], -geo.d[2]]);
