/**
 * Steel member view for the S3D steel routes (plant 11 S3D, TECHNICAL_SPEC §5.5): axis, orientation vector, frame determinant, cardinal point
 * and plant coordinates of every `add_steel_member` member. The frame comes from `sweepFrame`, the function `export_ifc` places members with,
 * so the orientation vector written to CIS/2 and SDNF is the IFC `RefDirection` of the same member (VC-S3D-08).
 * @invariant pure; the orientation vector is the profile X axis `u` of the sweep frame (IFC RefDirection), the depth direction is `v`
 */

import type { CadDocument, Vec3 } from '@core/model/types';
import type { JointFixity, MemberRole } from '@aec/building/types';
import { toMm } from '@core/model/units';
import { ifcGuid } from '@lib/ifcGuid';
import { cross3, dot3, len3 } from '@lib/vec3';
import { getBuilding } from '../../../../building/model';
import { membersOf } from '../../../../industrial/common/memberSupport';
import { sweepFrame } from '../../../../shared/mesh';
import { findProfile } from '../../../../steel/profiles';
import { naturalCompare } from '../../../data/naturalSort';
import type { S3dProfile } from '../model';

/** A member without a cardinal point has its axis at the centre of the section bounding box (the IFC parametric profile position): cardinal point 5. */
export const WRITTEN_CARDINAL_POINT = 5;

/** S3D-STL-05: an axis shorter than this (mm) is degenerate. */
export const MIN_AXIS_MM = 1;

export interface SteelMemberView {
  readonly id: string;
  readonly mark: string;
  readonly role: MemberRole;
  /** The llull section name (key of the `section` table). */
  readonly section: string;
  /** The llull grade (key of the `material` table). */
  readonly grade: string;
  /** The section is in the llull catalogue (a prismatic section with a known name). */
  readonly profileKnown: boolean;
  /** Axis ends in plant coordinates, in the profile length unit (mm or m). */
  readonly start: Vec3;
  readonly end: Vec3;
  /** Unit axis `a` and orientation vector `o` in plant coordinates; depth direction `v`. */
  readonly axis: Vec3;
  readonly orientation: Vec3;
  readonly depth: Vec3;
  readonly lengthMm: number;
  /** det(a, o, v): +1 for a member that is not mirrored, -1 for a mirrored one (`mirror`: the target import refuses mirrored frames). */
  readonly determinant: number;
  readonly cardinalPoint: number;
  /** The section is mirrored about its vertical axis (SDNF mirror X flag). */
  readonly mirror: boolean;
  readonly guid: string;
  readonly startJoint: JointFixity | undefined;
  readonly endJoint: JointFixity | undefined;
}

const ZERO: Vec3 = [0, 0, 0];

const clean = (value: number): number => (Object.is(value, -0) ? 0 : value);

/** Rotation about +Z by `degrees` (counter-clockwise) of a direction or a point. */
export function rotateZ(point: Vec3, degrees: number): Vec3 {
  if (degrees === 0) return [clean(point[0]), clean(point[1]), clean(point[2])];
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [clean(point[0] * cos - point[1] * sin), clean(point[0] * sin + point[1] * cos), point[2]];
}

/** The S3D plant transform of the profile: model millimetres -> plant coordinates in the profile length unit. */
export function plantTransform(profile: S3dProfile): { readonly point: (mm: Vec3) => Vec3; readonly direction: (direction: Vec3) => Vec3 } {
  const placed = profile.origin.mode === 'site_placement';
  const degrees = placed ? profile.origin.rotationDeg : 0;
  const [east, north, up] = placed ? profile.origin.offsetM : [0, 0, 0];
  const offset: Vec3 = [(east as number) * 1000, (north as number) * 1000, (up as number) * 1000];
  const unit = profile.units.length === 'm' ? 0.001 : 1;
  return {
    point: (mm) => {
      const turned = rotateZ(mm, degrees);
      return [clean((turned[0] + offset[0]) * unit), clean((turned[1] + offset[1]) * unit), clean((turned[2] + offset[2]) * unit)];
    },
    direction: (direction) => rotateZ(direction, degrees),
  };
}

const finite3 = (point: Vec3): boolean => point.every((value) => Number.isFinite(value));

/** Seed of the CIS/2 GUID of a member (TECHNICAL_SPEC §2). */
export const cis2GuidOf = (memberId: string): string => ifcGuid(`cis2:${memberId}`);

/** Members of the document in natural id order, each with its plant frame; `scope` limits them to those ids. */
export function steelMemberViews(doc: CadDocument, profile: S3dProfile, scope?: ReadonlySet<string>): SteelMemberView[] {
  const building = getBuilding(doc);
  const transform = plantTransform(profile);
  const views: SteelMemberView[] = [];
  for (const member of membersOf(building)) {
    if (scope !== undefined && !scope.has(member.id)) continue;
    const level = building.levels[member.levelId];
    const elevation = level === undefined ? 0 : level.elevation;
    const place = (point: Vec3): Vec3 => [toMm(doc, point[0]), toMm(doc, point[1]), toMm(doc, point[2] + elevation)];
    const startMm = place(member.start);
    const endMm = place(member.end);
    const frame = finite3(startMm) && finite3(endMm) ? sweepFrame(startMm, endMm, member.roll) : null;
    const axis = frame?.d ?? ZERO;
    const orientation = frame?.u ?? ZERO;
    const depth = frame?.v ?? ZERO;
    views.push({
      id: member.id,
      mark: member.mark,
      role: member.role,
      section: member.profile,
      grade: member.material,
      profileKnown: findProfile(member.profile) !== undefined,
      start: transform.point(startMm),
      end: transform.point(endMm),
      axis: transform.direction(axis),
      orientation: transform.direction(orientation),
      depth: transform.direction(depth),
      lengthMm: frame === null ? 0 : frame.length,
      determinant: clean(dot3(axis, cross3(orientation, depth)) * (member.mirror === true ? -1 : 1)),
      cardinalPoint: member.cardinalPoint ?? WRITTEN_CARDINAL_POINT,
      mirror: member.mirror === true,
      guid: cis2GuidOf(member.id),
      startJoint: member.startJoint,
      endJoint: member.endJoint,
    });
  }
  return views.sort((a, b) => naturalCompare(a.id, b.id));
}

/** S3D-STL-06: why the orientation vector is not usable (unit length within 1e-9, not parallel to the axis within 1e-6), or null. */
export function orientationProblem(axis: Vec3, orientation: Vec3): string | null {
  if (!finite3(axis) || !finite3(orientation)) return 'the orientation vector or the axis is not finite';
  if (Math.abs(len3(orientation) - 1) > 1e-9) return `the orientation vector has length ${len3(orientation)}, not 1`;
  if (Math.abs(dot3(orientation, axis)) > 1e-6)
    return `the orientation vector is not perpendicular to the axis (o.a = ${dot3(orientation, axis)})`;
  return null;
}
