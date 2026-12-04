/** DSTV NC1 pieces for steel members: end-plate cutback, rafter pitch cut, eaves bolt holes. Millimetres. */

import { memberCentre } from '../../steel/cardinal';
import { toDegrees } from '@lib/angle';
import type { BuildingLevel, MomentConnectionElement, SteelMemberElement } from '@aec/building/types';
import type { CadDocument, Vec2, Vec3 } from '@core/model/types';
import { toMm } from '@core/model/units';
import { round } from '../../shared/numeric';
import { sweepFrame, type SweepFrame } from '../../shared/mesh';
import { add3, distanceSq3, dot3, scale3, sub3 } from '@lib/vec3';
import type { SteelProfile } from '../../steel/profiles';
import { atLevel } from '../evaluate';
import { connectionSolids } from '../connections/evaluateConnections';

export const END_PLATE_HOLE_CLEARANCE_MM = 2;
export const ANCHOR_HOLE_CLEARANCE_MM = 4;

type DstvFace = 'o' | 'u' | 'v';

export type NcHole = { readonly face: DstvFace; readonly x: number; readonly y: number; readonly diameter: number };

export interface NcPiece {
  readonly kind: 'member' | 'plate';
  readonly mark: string;
  readonly grade: string;
  readonly profileName: string;
  readonly code: string;
  readonly length: number;
  readonly height: number;
  readonly flangeWidth: number;
  readonly flangeThickness: number;
  readonly webThickness: number;
  readonly massPerMetre: number;
  readonly paintPerMetre: number;
  /** Cut angles in degrees: web start, web end, flange start, flange end. */
  readonly cuts: readonly [number, number, number, number];
  readonly holes: ReadonlyArray<NcHole>;
  /** Holes the connection puts outside the flange / web of the section (a cardinal point moved the section away from the node): not written, counted here. Members only. */
  readonly outsideHoles?: number;
  /** AK outer contour (mm, plate corner origin), plates only. */
  readonly contour: ReadonlyArray<readonly [number, number]>;
  readonly sourceIds: ReadonlyArray<string>;
}

const CODE_BY_SHAPE: Readonly<Record<SteelProfile['shape'], string>> = {
  I: 'I',
  U: 'U',
  C: 'U',
  SHS: 'M',
  RHS: 'M',
  CHS: 'RO',
  L: 'L',
  FL: 'B',
  RD: 'RU',
};

/** Rafter end cut: the end plate is vertical, so the cut equals the roof pitch. */
function pitchCut(member: SteelMemberElement): number {
  if (member.role !== 'rafter') return 0;
  const [dx, dy, dz] = sub3(member.end, member.start);
  const horizontal = Math.hypot(dx, dy);
  if (horizontal <= 0.2 * Math.hypot(dx, dy, dz)) return 0;
  return round(toDegrees(Math.atan2(Math.abs(dz), horizontal)));
}

/** The moment connections of a building with the members and levels they reference. */
export interface JointLookup {
  readonly connections: ReadonlyArray<MomentConnectionElement>;
  readonly members: Readonly<Record<string, SteelMemberElement | undefined>>;
  readonly levels: Readonly<Record<string, BuildingLevel | undefined>>;
}

/** Length (document units) removed from a member by the end plates welded to its ends. */
function endPlateCutback(doc: CadDocument, member: SteelMemberElement, direction: Vec3, joints: JointLookup): number {
  const { connections, members, levels } = joints;
  const ends = { start: 0, end: 0 };
  const centre = memberCentre(doc, member);
  const [start, end] = [
    atLevel(levels[member.levelId] as BuildingLevel, centre.start),
    atLevel(levels[member.levelId] as BuildingLevel, centre.end),
  ];
  for (const connection of connections) {
    const level = levels[connection.levelId];
    if (!level || (connection.rafterId !== member.id && connection.otherId !== member.id)) continue;
    const plates = connectionSolids(doc, connection, members, level)?.filter((solid) => solid.part.startsWith('plate'));
    for (const solid of plates ?? []) {
      const atStart = distanceSq3(solid.origin, start) <= distanceSq3(solid.origin, end);
      const into = atStart ? direction : scale3(direction, -1);
      const joint = atStart ? start : end;
      const slope = dot3(into, solid.along);
      if (slope <= 1e-6) continue;
      const hosted = connection.rafterId === member.id ? solid.part === 'plate' : connection.kind === 'apex' && solid.part === 'plate-2';
      if (!hosted) continue;
      const cutback = dot3(sub3(solid.origin, joint), into) + solid.depth / slope;
      ends[atStart ? 'start' : 'end'] = Math.max(ends[atStart ? 'start' : 'end'], cutback);
    }
  }
  return ends.start + ends.end;
}

export function outlineMean(outline: ReadonlyArray<Vec2>): Vec2 {
  const count = outline.length;
  return outline.reduce<Vec2>((sum, point) => [sum[0] + point[0] / count, sum[1] + point[1] / count], [0, 0]);
}

function memberHoles(
  doc: CadDocument,
  member: SteelMemberElement,
  profile: SteelProfile,
  joints: JointLookup,
): { holes: NcHole[]; outside: number } {
  const { connections, members, levels } = joints;
  const mm = (value: number): number => toMm(doc, value);
  const holes: NcHole[] = [];
  for (const connection of connections) {
    const level = levels[connection.levelId];
    if (connection.kind !== 'eaves' || connection.otherId !== member.id || !level) continue;
    const solids = connectionSolids(doc, connection, members, level);
    const centre = memberCentre(doc, member);
    const [start, end] = [atLevel(level, centre.start), atLevel(level, centre.end)];
    const frame = sweepFrame(start, end, member.roll);
    if (!solids || !frame) continue;
    for (const solid of solids) {
      if (!solid.part.startsWith('bolt-')) continue;
      const [cx, cy] = outlineMean(solid.outline);
      const centre = add3(add3(solid.origin, scale3(solid.x, cx)), scale3(solid.y, cy));
      const offset = sub3(centre, start);
      const throughFlange = Math.abs(dot3(solid.along, frame.v)) >= Math.abs(dot3(solid.along, frame.u));
      const diameter = round(mm(connection.boltDiameter) + END_PLATE_HOLE_CLEARANCE_MM);
      const x = round(mm(dot3(offset, frame.d)));
      holes.push(
        throughFlange
          ? { face: dot3(solid.along, frame.v) > 0 ? 'o' : 'u', x, y: round(mm(dot3(offset, frame.u)) + profile.b / 2), diameter }
          : { face: 'v', x, y: round(mm(dot3(offset, frame.v)) + profile.h / 2), diameter },
      );
    }
  }
  const within = (hole: NcHole): boolean => hole.y >= 0 && hole.y <= (hole.face === 'v' ? profile.h : profile.b);
  return { holes: holes.filter(within), outside: holes.filter((hole) => !within(hole)).length };
}

export function memberPiece(
  doc: CadDocument,
  element: SteelMemberElement,
  profile: SteelProfile,
  frame: SweepFrame,
  joints: JointLookup,
): NcPiece {
  const cut = pitchCut(element);
  const cutback = endPlateCutback(doc, element, frame.d, joints);
  const placed = memberHoles(doc, element, profile, joints);
  return {
    kind: 'member',
    mark: element.mark,
    grade: element.material,
    profileName: profile.name,
    code: CODE_BY_SHAPE[profile.shape],
    length: round(toMm(doc, frame.length - cutback)),
    height: profile.h,
    flangeWidth: profile.b,
    flangeThickness: profile.tf,
    webThickness: profile.tw,
    massPerMetre: profile.massPerMetre,
    paintPerMetre: round(profile.perimeter / 1000),
    cuts: [cut, cut, 0, 0],
    holes: placed.holes,
    outsideHoles: placed.outside,
    contour: [],
    sourceIds: [element.id],
  };
}
