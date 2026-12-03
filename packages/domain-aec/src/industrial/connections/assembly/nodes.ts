/** Member geometry in world mm and the node search of the connection commands: a member end within a tolerance of another member's section. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { SteelMemberElement } from '@aec/building/types';
import { add3, dot3, hypot3, scale3, sub3 } from '@lib/vec3';
import { elementsOf, getBuilding } from '../../../building/model';
import { sweepFrame } from '../../../shared/mesh';
import { memberCentre } from '../../../steel/cardinal';
import { envelopeDepth, envelopeWidth, findProfile, type SteelProfile } from '../../../steel/profiles';

export interface MemberGeo {
  readonly id: string;
  readonly member: SteelMemberElement;
  readonly profile: SteelProfile;
  readonly elevation: number;
  /** The member axis (the nodes: cardinal point line), world mm. */
  readonly start: Vec3;
  readonly end: Vec3;
  /** The section centre line (the axis moved from the cardinal point to the centre of the enclosing rectangle): the box of the section is centred on it. */
  readonly centreStart: Vec3;
  readonly centreEnd: Vec3;
  /** Unit axis start -> end and the section axes (u = width b, v = depth h). */
  readonly d: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
  readonly length: number;
}

/** Members with a catalogue section and a non-zero axis, by id, in element order (world mm; level elevation added). */
export function memberGeos(doc: CadDocument): Map<string, MemberGeo> {
  const building = getBuilding(doc);
  const geos = new Map<string, MemberGeo>();
  for (const member of elementsOf(building, 'member')) {
    const profile = findProfile(member.profile);
    const level = building.levels[member.levelId];
    if (profile === undefined || level === undefined) continue;
    const start: Vec3 = [member.start[0], member.start[1], level.elevation + member.start[2]];
    const end: Vec3 = [member.end[0], member.end[1], level.elevation + member.end[2]];
    const frame = sweepFrame(start, end, member.roll);
    if (frame === null) continue;
    const centre = memberCentre(doc, member);
    geos.set(member.id, {
      id: member.id,
      member,
      profile,
      elevation: level.elevation,
      start,
      end,
      centreStart: [centre.start[0], centre.start[1], level.elevation + centre.start[2]],
      centreEnd: [centre.end[0], centre.end[1], level.elevation + centre.end[2]],
      d: frame.d,
      u: frame.u,
      v: frame.v,
      length: frame.length,
    });
  }
  return geos;
}

export const endPoint = (geo: MemberGeo, end: 'start' | 'end'): Vec3 => (end === 'start' ? geo.start : geo.end);

/** Half extent of the member's section box along the unit `direction` (support function of the b x h rectangle). */
export const halfExtentAlong = (geo: MemberGeo, direction: Vec3): number =>
  (Math.abs(dot3(direction, geo.u)) * envelopeWidth(geo.profile)) / 2 + (Math.abs(dot3(direction, geo.v)) * envelopeDepth(geo.profile)) / 2;

/** Point of the member's section centre line (its axis when the cardinal point is the centre) closest to `point`, its parameter t in 0..1 and the distance. */
export function closestOnAxis(geo: MemberGeo, point: Vec3): { point: Vec3; t: number; distance: number } {
  const t = Math.min(1, Math.max(0, dot3(sub3(point, geo.centreStart), geo.d) / geo.length));
  const onAxis = add3(geo.centreStart, scale3(geo.d, t * geo.length));
  return { point: onAxis, t, distance: hypot3(sub3(point, onAxis)) };
}

export interface Node {
  readonly support: MemberGeo;
  /** Closest axis point of the support. */
  readonly axisPoint: Vec3;
  /** Distance from the member end to the support section surface (negative = inside it), mm. */
  readonly gapMm: number;
}

/** The support whose section surface is nearest to the member end and within `toleranceMm`, or null (the member itself is excluded, ties by id). */
export function findNode(
  geos: ReadonlyMap<string, MemberGeo>,
  geo: MemberGeo,
  end: 'start' | 'end',
  toleranceMm: number,
  only?: ReadonlySet<string>,
): Node | null {
  const point = endPoint(geo, end);
  let best: Node | null = null;
  for (const support of geos.values()) {
    if (support.id === geo.id || (only !== undefined && !only.has(support.id))) continue;
    const { point: axisPoint, distance } = closestOnAxis(support, point);
    const direction: Vec3 = distance > 1e-9 ? scale3(sub3(point, axisPoint), 1 / distance) : [0, 0, 1];
    const gapMm = distance - halfExtentAlong(support, direction);
    if (gapMm > toleranceMm) continue;
    if (best === null || gapMm < best.gapMm - 1e-9) best = { support, axisPoint, gapMm };
  }
  return best;
}

/** The node of the end of `geo` against a given `support` (no tolerance test): closest axis point and the surface gap. */
export function nodeAgainst(geo: MemberGeo, end: 'start' | 'end', support: MemberGeo): Node {
  const point = endPoint(geo, end);
  const { point: axisPoint, distance } = closestOnAxis(support, point);
  const direction: Vec3 = distance > 1e-9 ? scale3(sub3(point, axisPoint), 1 / distance) : [0, 0, 1];
  return { support, axisPoint, gapMm: distance - halfExtentAlong(support, direction) };
}
