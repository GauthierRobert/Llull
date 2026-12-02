/**
 * The openings cut in gratings and steel members by realized provisions (S3P-STR-08): read from `doc.systems.penetrations` so the host's evaluated mesh, its clash bodies and the crossing
 * check all honour the same voids. A member web hole is stored in the member frame, so it moves with the member.
 * @invariant pure; reads the slice only (no import of the penetrations commands)
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import type { GratingElement, SteelMemberElement } from '@aec/building/types';
import { toMm } from '@core/model/units';
import { distance3 } from '@lib/vec3';
import { pointInPolygon } from '@lib/polygon';
import { getPenetrations, provisionsOf } from '../systems/penetrations/model';
import { findProfile } from './profiles';

export interface MemberHole {
  readonly alongMm: number;
  readonly acrossMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly round: boolean;
}

type HostDoc = Pick<CadDocument, 'systems' | 'building' | 'units'>;

/**
 * Web holes of member `memberId` that STILL FIT it now, in provision order: the member must be an untapered I section and the hole must lie inside its length and its web
 * (a hole outside it, or on a re-profiled member, is not a hole any more: the evaluated mesh, the clash boxes and the crossing check ignore it, and `reconcile` releases it).
 */
export function memberHolesOf(doc: HostDoc, memberId: string): MemberHole[] {
  const member = doc.building?.elements[memberId];
  return member?.category === 'member' ? memberHolesFor(doc, member) : [];
}

/** `memberHolesOf` for a member element as given (an evaluation reads the element being evaluated, not the stored one). */
export function memberHolesFor(doc: HostDoc, member: SteelMemberElement): MemberHole[] {
  if (doc.systems?.penetrations === undefined) return [];
  const memberId = member.id;
  const profile = member?.category === 'member' ? findProfile(member.profile) : undefined;
  if (profile === undefined || profile.shape !== 'I' || profile.taper !== undefined) return [];
  const length = toMm(doc, distance3(member.start, member.end));
  const web = profile.h / 2 - profile.tf;
  return provisionsOf(getPenetrations(doc)).flatMap((provision) => {
    const hole =
      provision.realized?.kind === 'member_opening' && provision.realized.hostId === memberId ? provision.realized.hole : undefined;
    const fits =
      hole !== undefined &&
      hole.alongMm - hole.widthMm / 2 >= -1e-6 &&
      hole.alongMm + hole.widthMm / 2 <= length + 1e-6 &&
      Math.abs(hole.acrossMm) + hole.heightMm / 2 <= web + 1e-6;
    return fits ? [hole] : [];
  });
}

/** Plan polygons cut in grating `gratingId` that still lie inside the panel, in provision order. */
export function gratingHolesOf(doc: HostDoc, gratingId: string): Vec2[][] {
  const grating = doc.building?.elements[gratingId];
  return grating?.category === 'grating' ? gratingHolesFor(doc, grating) : [];
}

/** `gratingHolesOf` for a grating element as given. */
export function gratingHolesFor(doc: HostDoc, grating: GratingElement): Vec2[][] {
  if (doc.systems?.penetrations === undefined) return [];
  const gratingId = grating.id;
  return provisionsOf(getPenetrations(doc)).flatMap((provision) => {
    const outline =
      provision.realized?.kind === 'grating_opening' && provision.realized.hostId === gratingId ? provision.realized.outline : undefined;
    const points = outline?.map((point): Vec2 => [point[0], point[1]]);
    return points !== undefined && points.every((point) => pointInPolygon(point, grating.boundary)) ? [points] : [];
  });
}

/** A stable text of the openings of a host (memo key of its evaluation; empty without openings). */
export const hostOpeningsKey = (doc: HostDoc, host: SteelMemberElement | GratingElement): string => {
  const holes =
    host.category === 'member' ? [JSON.stringify(memberHolesFor(doc, host)), '[]'] : ['[]', JSON.stringify(gratingHolesFor(doc, host))];
  return holes[0] === '[]' && holes[1] === '[]' ? '' : holes.join('|');
};

/** The `hostOpeningsKey` of every member and grating of `doc`, joined (reconcile compares it before / after to know when to re-evaluate the building). */
export const allHostOpeningsKey = (doc: HostDoc): string =>
  JSON.stringify(
    provisionsOf(getPenetrations(doc)).flatMap((provision) => {
      const { realized } = provision;
      if (realized?.kind === 'member_opening') return [provision.id, realized, memberHolesOf(doc, realized.hostId).length];
      if (realized?.kind === 'grating_opening') return [provision.id, realized, gratingHolesOf(doc, realized.hostId).length];
      return [];
    }),
  );
