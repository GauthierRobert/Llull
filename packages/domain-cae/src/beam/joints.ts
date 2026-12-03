/**
 * Beam joints (05 §13.x): where the axes of two beam parts meet, the parts share one mesh node (a rigid joint: all 6 dofs are common). An END node of a part joins every
 * end or interior point of another part within the joint tolerance; a part whose interior is touched by another part's end is split there (the node is an element
 * boundary), so a T-joint shares its node too. Interior nodes never merge, so parallel bars close to each other stay separate structures.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, distance3, dot3, len3, scale3, sub3 } from '@lib/vec3';

/** Named default (AF-31): two points are one joint when closer than this fraction of the smallest section depth of the analysis (reported in the fea_mesh summary). */
export const JOINT_FRACTION = 1e-3;

/** The axis of one part in analysis units. */
export interface JointMember {
  readonly entityId: string;
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly length: number;
}

const endOf = (member: JointMember): Vec3 => add3(member.start, scale3(member.axis, member.length));

/**
 * Axial stations (analysis units, ascending, excluding both ends and each other by more than `tolerance`) at which an end of another member touches the interior of `member`.
 * @invariant a touching end is within `tolerance` of the axis and further than `tolerance` from both ends of `member`
 */
export function splitStations(member: JointMember, others: readonly JointMember[], tolerance: number): number[] {
  const found: number[] = [];
  for (const other of others) {
    if (other === member) continue;
    for (const point of [other.start, endOf(other)]) {
      const offset = sub3(point, member.start);
      const along = dot3(offset, member.axis);
      if (along <= tolerance || along >= member.length - tolerance) continue;
      if (len3(sub3(offset, scale3(member.axis, along))) > tolerance) continue;
      if (found.every((station) => Math.abs(station - along) > tolerance)) found.push(along);
    }
  }
  return found.sort((a, b) => a - b);
}

/** One joint node: its id, position (analysis units) and the parts that share it. */
export interface Joint {
  readonly node: number;
  readonly point: Vec3;
  readonly parts: readonly string[];
}

/** Station nodes (part ends and split points) that merge within a tolerance. */
export interface StationRegistry {
  /** The node at `point` (within the tolerance of an earlier station node of any part), else `create(point)`; records `entityId` as a user of it. */
  readonly node: (point: Vec3, entityId: string, create: (point: Vec3) => number) => number;
  /** Nodes used by more than one part, in node order. */
  readonly joints: () => Joint[];
}

export function stationRegistry(tolerance: number): StationRegistry {
  const stations: { node: number; point: Vec3; parts: Set<string> }[] = [];
  return {
    node: (point, entityId, create) => {
      const existing = stations.find((station) => distance3(station.point, point) <= tolerance);
      if (existing !== undefined) {
        existing.parts.add(entityId);
        return existing.node;
      }
      const node = create(point);
      stations.push({ node, point, parts: new Set([entityId]) });
      return node;
    },
    joints: () =>
      stations
        .filter((station) => station.parts.size > 1)
        .map((station) => ({ node: station.node, point: station.point, parts: [...station.parts] }))
        .sort((a, b) => a.node - b.node),
  };
}

/** Parts grouped into structures: two parts are one structure when they share a node. Groups keep the order of `partNodes`. */
export function structuresOf(partNodes: ReadonlyMap<string, readonly number[]>): string[][] {
  let groups: { parts: string[]; nodes: Set<number> }[] = [];
  for (const [entityId, nodes] of partNodes) {
    const touching = groups.filter((group) => nodes.some((node) => group.nodes.has(node)));
    groups = [
      ...groups.filter((group) => !touching.includes(group)),
      {
        parts: [...touching.flatMap((group) => group.parts), entityId],
        nodes: new Set([...touching.flatMap((group) => [...group.nodes]), ...nodes]),
      },
    ];
  }
  return groups.map((group) => group.parts);
}
