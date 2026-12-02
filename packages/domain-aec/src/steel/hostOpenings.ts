/**
 * The openings cut in gratings and steel members by realized provisions (S3P-STR-08): read from `doc.systems.penetrations` so the host's evaluated mesh, its clash bodies and the crossing
 * check all honour the same voids. A member web hole is stored in the member frame, so it moves with the member.
 * @invariant pure; reads the slice only (no import of the penetrations commands)
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { getPenetrations, provisionsOf } from '../systems/penetrations/model';

export interface MemberHole {
  readonly alongMm: number;
  readonly acrossMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly round: boolean;
}

/** Web holes of member `memberId`, in provision order. */
export function memberHolesOf(doc: Pick<CadDocument, 'systems'>, memberId: string): MemberHole[] {
  return provisionsOf(getPenetrations(doc)).flatMap((provision) =>
    provision.realized?.kind === 'member_opening' && provision.realized.hostId === memberId && provision.realized.hole !== undefined
      ? [provision.realized.hole]
      : [],
  );
}

/** Plan polygons cut in grating `gratingId`, in provision order. */
export function gratingHolesOf(doc: Pick<CadDocument, 'systems'>, gratingId: string): Vec2[][] {
  return provisionsOf(getPenetrations(doc)).flatMap((provision) =>
    provision.realized?.kind === 'grating_opening' && provision.realized.hostId === gratingId && provision.realized.outline !== undefined
      ? [provision.realized.outline.map((point): Vec2 => [point[0], point[1]])]
      : [],
  );
}

/** A stable text of the openings of a host (memo key of its evaluation; empty without openings). */
export const hostOpeningsKey = (doc: Pick<CadDocument, 'systems'>, hostId: string): string => {
  const holes = [JSON.stringify(memberHolesOf(doc, hostId)), JSON.stringify(gratingHolesOf(doc, hostId))];
  return holes[0] === '[]' && holes[1] === '[]' ? '' : holes.join('|');
};

/** The `hostOpeningsKey` of every member and grating of `doc`, joined (reconcile compares it before / after to know when to re-evaluate the building). */
export const allHostOpeningsKey = (doc: Pick<CadDocument, 'systems'>): string =>
  JSON.stringify(
    provisionsOf(getPenetrations(doc)).flatMap((provision) =>
      provision.realized?.kind === 'member_opening' || provision.realized?.kind === 'grating_opening'
        ? [provision.id, provision.realized]
        : [],
    ),
  );
