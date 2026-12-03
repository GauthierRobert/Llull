/**
 * Beam joints (05 §13.x): where the axes of two beam parts meet, the parts share one mesh node (a rigid joint: all 6 dofs are common). An END node of a part joins every
 * end or interior point of another part within the joint tolerance; a part whose interior is touched by another part's end is split there (the node is an element
 * boundary), so a T-joint shares its node too. Interior nodes never merge, so parallel bars close to each other stay separate structures.
 * Contact joints (`planContacts`): an end that lies inside the section outline of another, non-parallel part is moved onto that part's axis (centre-line modelling of
 * abutting boxes); an end that just misses (within one section depth, not joined) is refused by name.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, distance3, dot3, len3, normalize3, scale3, sub3 } from '@lib/vec3';
import type { BeamRefusal } from './section';

/** Named default (AF-31): two points are one joint when closer than this fraction of the smallest section depth of the analysis (reported in the fea_mesh summary). */
export const JOINT_FRACTION = 1e-3;

/** The axis of one part in analysis units. */
export interface JointMember {
  readonly entityId: string;
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly length: number;
  /** Section local 1-axis (unit, normal to `axis`). */
  readonly u: Vec3;
  /** Half sides of a rectangular section along `u` and `axis x u`; null for a round one (then `radius` is its outer radius). */
  readonly half: readonly [number, number] | null;
  readonly radius: number;
  /** Section depth (largest outer size). */
  readonly depth: number;
}

/** Named default (AF-31): an end is not moved onto another part's axis when that would turn its member by more than this angle. */
const MAX_TILT = (5 * Math.PI) / 180;
/** Axes closer than this angle (cosine) are parallel: side-by-side bars are neither contact-joined nor near-missed. */
const PARALLEL_COS = Math.cos((5 * Math.PI) / 180);

/** An end moved onto the axis of another part. */
export interface ContactMove {
  readonly entityId: string;
  readonly end: 'start' | 'end';
  readonly onto: string;
  readonly from: Vec3;
  readonly to: Vec3;
}

interface Candidate {
  readonly other: JointMember;
  readonly along: number;
  readonly lateral: number;
  readonly gap: number;
  readonly foot: Vec3;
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

const endPoints = (member: JointMember): readonly [Vec3, Vec3] => [member.start, endOf(member)];

/** Where `point` lies against `other`: axial position, lateral distance to the axis, distance to the axis segment and its nearest point. */
function candidateOf(point: Vec3, other: JointMember): Candidate {
  const offset = sub3(point, other.start);
  const along = dot3(offset, other.axis);
  const lateral = len3(sub3(offset, scale3(other.axis, along)));
  const foot = add3(other.start, scale3(other.axis, Math.min(other.length, Math.max(0, along))));
  return { other, along, lateral, gap: distance3(point, foot), foot };
}

/** `point` is inside the section outline of `other` (grown by `tolerance`), looking along its axis. */
function insideOutline(point: Vec3, other: JointMember, tolerance: number): boolean {
  const lateralVector = sub3(sub3(point, other.start), scale3(other.axis, dot3(sub3(point, other.start), other.axis)));
  const du = Math.abs(dot3(lateralVector, other.u));
  const dv = Math.abs(dot3(lateralVector, cross3(other.axis, other.u)));
  return other.half === null
    ? Math.hypot(du, dv) <= other.radius + tolerance
    : du <= other.half[0] + tolerance && dv <= other.half[1] + tolerance;
}

/** What a joint check reports in document units. */
export interface JointUnits {
  readonly tolerance: number;
  /** Multiply analysis lengths by this to get document lengths. */
  readonly toDocument: number;
  readonly unit: string;
}

const where = (point: Vec3, units: JointUnits): string =>
  `(${point.map((value) => Number((value * units.toDocument).toPrecision(6))).join(', ')})`;

/**
 * Contact joints of `members` (analysis units): an END that is not within the tolerance of another part's axis but lies inside the section outline of a non-parallel part (its
 * projection on that part's axis within the part's length) is moved onto that axis, nearest part first; the member keeps its other end. Then every end that is within one section
 * depth (of either part) of a non-parallel part without being joined to it is a near miss.
 * @failure an end within one section depth of a part but neither inside its outline nor within the tolerance -> FEA_BEAM_JOINT_NEAR_MISS naming the gap and both points; a move that would turn a member by more than 5 degrees -> FEA_BEAM_JOINT_NEAR_MISS
 */
export function planContacts(
  members: readonly JointMember[],
  units: JointUnits,
): { readonly members: JointMember[]; readonly moves: ContactMove[] } | BeamRefusal {
  const joined = new Set<string>();
  const near: { readonly member: JointMember; readonly end: 'start' | 'end'; readonly point: Vec3; readonly candidate: Candidate }[] = [];
  const moved = new Map<string, { start: Vec3; end: Vec3 }>(
    members.map((member) => [member.entityId, { start: member.start, end: endOf(member) }]),
  );
  const moves: ContactMove[] = [];
  const pair = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const member of members) {
    endPoints(member).forEach((point, index) => {
      const end = index === 0 ? 'start' : 'end';
      const others = members.filter((other) => other !== member).map((other) => candidateOf(point, other));
      const exact = others.filter(
        ({ other, along, lateral }) => lateral <= units.tolerance && along >= -units.tolerance && along <= other.length + units.tolerance,
      );
      for (const hit of exact) joined.add(pair(member.entityId, hit.other.entityId));
      if (exact.length > 0) return;
      const crossing = others.filter(({ other }) => Math.abs(dot3(member.axis, other.axis)) < PARALLEL_COS);
      const inside = crossing
        .filter(({ other }) => !joined.has(pair(member.entityId, other.entityId)))
        .filter(
          ({ other, along }) =>
            along >= -units.tolerance && along <= other.length + units.tolerance && insideOutline(point, other, units.tolerance),
        )
        .sort((a, b) => a.lateral - b.lateral)[0];
      if (inside !== undefined) {
        const target = add3(inside.other.start, scale3(inside.other.axis, Math.min(inside.other.length, Math.max(0, inside.along))));
        joined.add(pair(member.entityId, inside.other.entityId));
        moves.push({ entityId: member.entityId, end, onto: inside.other.entityId, from: point, to: target });
        const current = moved.get(member.entityId);
        if (current !== undefined) moved.set(member.entityId, { ...current, [end]: target });
        return;
      }
      const closest = crossing.filter(({ other, gap }) => gap <= Math.max(member.depth, other.depth)).sort((a, b) => a.gap - b.gap)[0];
      if (closest !== undefined) near.push({ member, end, point, candidate: closest });
    });
  }
  const miss = near.find(({ member, candidate }) => !joined.has(pair(member.entityId, candidate.other.entityId)));
  if (miss !== undefined) {
    const { member, end, point, candidate } = miss;
    return {
      code: 'FEA_BEAM_JOINT_NEAR_MISS',
      message: `the ${end} end of '${member.entityId}' at ${where(point, units)} ${units.unit} is ${Number((candidate.gap * units.toDocument).toPrecision(4))} ${units.unit} from '${candidate.other.entityId}' (nearest point ${where(candidate.foot, units)}): not within the joint tolerance (${Number((units.tolerance * units.toDocument).toPrecision(3))} ${units.unit}) and not inside its section outline, so it is not joined and the member would float: move the end onto the other member, or separate the members by more than a section depth`,
    };
  }
  const result: JointMember[] = [];
  for (const member of members) {
    const ends = moved.get(member.entityId);
    if (ends === undefined || !moves.some((move) => move.entityId === member.entityId)) {
      result.push(member);
      continue;
    }
    const length = distance3(ends.start, ends.end);
    const axis = normalize3(sub3(ends.end, ends.start));
    const tilt = Math.acos(Math.min(1, dot3(axis, member.axis)));
    if (tilt > MAX_TILT)
      return {
        code: 'FEA_BEAM_JOINT_NEAR_MISS',
        message: `joining '${member.entityId}' to the part it touches would turn it by ${Number(((tilt * 180) / Math.PI).toPrecision(3))} degrees (limit ${Number(((MAX_TILT * 180) / Math.PI).toPrecision(2))}): move its end onto the other member's axis`,
      };
    result.push({ ...member, start: ends.start, axis, length });
  }
  return { members: result, moves };
}
