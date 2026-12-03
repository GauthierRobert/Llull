/**
 * The openings cut in gratings and steel members by realized provisions (S3P-STR-08): read from `doc.systems.penetrations` so the host's evaluated mesh, its clash bodies and the crossing
 * check all honour the same voids. A member web hole is stored in the member frame and a grating opening in the panel frame (origin = first boundary vertex, x along the first edge), so both
 * move (and turn) with their host.
 * @invariant pure; reads the slice only (no import of the penetrations commands); provisions are grouped by host once per slice object (no per-host rescan)
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import type { GratingElement, SteelMemberElement } from '@aec/building/types';
import { toMm } from '@core/model/units';
import { distance3 } from '@lib/vec3';
import { pointInPolygon, rotatePoint2 } from '@lib/polygon';
import { getPenetrations, provisionsOf, type PenetrationsSlice, type Provision } from '../systems/penetrations/model';
import { findProfile } from './profiles';

export interface MemberHole {
  readonly alongMm: number;
  readonly acrossMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly round: boolean;
}

type HostDoc = Pick<CadDocument, 'systems' | 'building' | 'units'>;

const byHostCache = new WeakMap<PenetrationsSlice, ReadonlyMap<string, readonly Provision[]>>();

/** Realized member / grating provisions of the slice by host id (built once per slice object). */
function cutsByHost(slice: PenetrationsSlice): ReadonlyMap<string, readonly Provision[]> {
  const cached = byHostCache.get(slice);
  if (cached !== undefined) return cached;
  const grouped = new Map<string, Provision[]>();
  for (const provision of provisionsOf(slice)) {
    const kind = provision.realized?.kind;
    if (kind !== 'member_opening' && kind !== 'grating_opening') continue;
    grouped.set(provision.realized?.hostId ?? provision.hostId, [
      ...(grouped.get(provision.realized?.hostId ?? provision.hostId) ?? []),
      provision,
    ]);
  }
  byHostCache.set(slice, grouped);
  return grouped;
}

/** Whether `hole` still fits `member`: an untapered I section, the hole inside its length and its web. */
export function memberHoleFits(doc: HostDoc, member: SteelMemberElement, hole: MemberHole): boolean {
  const profile = findProfile(member.profile);
  if (profile === undefined || profile.shape !== 'I' || profile.taper !== undefined) return false;
  const length = toMm(doc, distance3(member.start, member.end));
  const web = profile.h / 2 - profile.tf;
  return (
    hole.alongMm - hole.widthMm / 2 >= -1e-6 &&
    hole.alongMm + hole.widthMm / 2 <= length + 1e-6 &&
    Math.abs(hole.acrossMm) + hole.heightMm / 2 <= web + 1e-6
  );
}

/** Web holes of member `memberId` that STILL FIT it now, in provision order (a hole outside the member, or on a re-profiled one, is not a hole any more; `reconcile` releases it). */
export function memberHolesOf(doc: HostDoc, memberId: string): MemberHole[] {
  const member = doc.building?.elements[memberId];
  return member?.category === 'member' ? memberHolesFor(doc, member) : [];
}

/** `memberHolesOf` for a member element as given (an evaluation reads the element being evaluated, not the stored one). */
export function memberHolesFor(doc: HostDoc, member: SteelMemberElement): MemberHole[] {
  if (doc.systems?.penetrations === undefined) return [];
  return (cutsByHost(doc.systems.penetrations).get(member.id) ?? []).flatMap((provision) => {
    const hole = provision.realized?.kind === 'member_opening' ? provision.realized.hole : undefined;
    return hole !== undefined && memberHoleFits(doc, member, hole) ? [hole] : [];
  });
}

/** Panel frame of a grating: origin = its first boundary vertex, x along its first edge. */
function panelFrame(grating: GratingElement): { origin: Vec2; angle: number } {
  const [a, b] = [grating.boundary[0] as Vec2, grating.boundary[1] as Vec2];
  return { origin: a, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

/** A world plan polygon in the panel frame of `grating` (what a grating opening stores). */
export function toPanelFrame(grating: GratingElement, polygon: readonly Vec2[]): Vec2[] {
  const { origin, angle } = panelFrame(grating);
  return polygon.map((point) => rotatePoint2([point[0] - origin[0], point[1] - origin[1]], -angle));
}

/** The world polygon of a panel-frame `outline` on `grating`. */
export function fromPanelFrame(grating: GratingElement, outline: readonly Vec2[]): Vec2[] {
  const { origin, angle } = panelFrame(grating);
  return outline.map((point) => {
    const [x, y] = rotatePoint2([point[0], point[1]], angle);
    return [x + origin[0], y + origin[1]];
  });
}

/** Plan polygons (world) cut in grating `gratingId` that still lie inside the panel, in provision order. */
export function gratingHolesOf(doc: HostDoc, gratingId: string): Vec2[][] {
  const grating = doc.building?.elements[gratingId];
  return grating?.category === 'grating' ? gratingHolesFor(doc, grating) : [];
}

/** `gratingHolesOf` for a grating element as given. */
export function gratingHolesFor(doc: HostDoc, grating: GratingElement): Vec2[][] {
  if (doc.systems?.penetrations === undefined) return [];
  return (cutsByHost(doc.systems.penetrations).get(grating.id) ?? []).flatMap((provision) => {
    const outline = provision.realized?.kind === 'grating_opening' ? provision.realized.outline : undefined;
    if (outline === undefined) return [];
    const world = fromPanelFrame(grating, outline);
    return world.every((point) => pointInPolygon(point, grating.boundary)) ? [world] : [];
  });
}

/** Whether the realization of `provision` (a member / grating cut) still holds on its host now. */
export function cutHolds(doc: HostDoc, provision: Provision): boolean {
  const { realized } = provision;
  const host = realized === undefined ? undefined : doc.building?.elements[realized.hostId];
  if (realized?.kind === 'member_opening')
    return host?.category === 'member' && realized.hole !== undefined && memberHoleFits(doc, host, realized.hole);
  if (realized?.kind === 'grating_opening')
    return (
      host?.category === 'grating' &&
      realized.outline !== undefined &&
      fromPanelFrame(
        host,
        realized.outline.map((point): Vec2 => [point[0], point[1]]),
      ).every((point) => pointInPolygon(point, host.boundary))
    );
  return true;
}

/** A stable text of the openings of a host (memo key of its evaluation; empty without openings). */
export const hostOpeningsKey = (doc: HostDoc, host: SteelMemberElement | GratingElement): string => {
  const holes =
    host.category === 'member' ? [JSON.stringify(memberHolesFor(doc, host)), '[]'] : ['[]', JSON.stringify(gratingHolesFor(doc, host))];
  return holes[0] === '[]' && holes[1] === '[]' ? '' : holes.join('|');
};

/** The realized member / grating cuts of `doc` with whether each still holds (reconcile compares it before / after to know when to re-evaluate the building); linear in the provisions. */
export const allHostOpeningsKey = (doc: HostDoc): string =>
  JSON.stringify(
    provisionsOf(getPenetrations(doc)).flatMap((provision) =>
      provision.realized?.kind === 'member_opening' || provision.realized?.kind === 'grating_opening'
        ? [provision.id, provision.realized, cutHolds(doc, provision)]
        : [],
    ),
  );
