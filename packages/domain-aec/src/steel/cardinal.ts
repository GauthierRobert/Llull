/**
 * Member cardinal points and mirror (S3P-STR-01). A cardinal point is a point of the section; the member axis (start / end) runs through it.
 * Numbering follows Smart 3D (docs/plant/12-smart3d-parity/research/structure_hvac_electrical_space.md §1.2, source B-ST6; the exact 10-15 placement is
 * UNVERIFIED, see validation/sources.md): 1-9 are the nine points of the section's enclosing rectangle, row by row from the bottom-left (1 bottom-left,
 * 2 bottom-centre, 3 bottom-right, 4 mid-left, 5 centre, 6 mid-right, 7 top-left, 8 top-centre, 9 top-right; left = -x of the section outline, the web side of a
 * channel / the heel of an angle; bottom = -y); 10 = the centroid; 11 left edge, 12 bottom edge, 13 right edge, 14 top edge, each at the centroid's other
 * coordinate; 15 = the shear centre (tabulated only for sections symmetric about both axes, where it is the centroid). 10-15 are refused for built-up sections.
 * Mirror reflects the section about its local vertical axis; the cardinal point belongs to the section, so the mirrored point moves with it.
 */

import type { CadDocument, Vec2, Vec3 } from '@core/model/types';
import type { SteelMemberElement } from '@aec/building/types';
import { fromMm } from '@core/model/units';
import { add3, scale3 } from '@lib/vec3';
import { sweepFrame } from '../shared/mesh';
import { findProfile, profileOutline, type SteelProfile } from './profiles';

export const CARDINAL_MIN = 1;
export const CARDINAL_MAX = 15;
/** The centre of the enclosing rectangle: what a member without a cardinal point uses. */
export const CARDINAL_CENTRE = 5;

export const isCardinalPoint = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= CARDINAL_MIN && value <= CARDINAL_MAX;

const centroids = new WeakMap<SteelProfile, Vec2>();

/** Area centroid of the section outline (holes subtract), mm from the centre of the enclosing rectangle. */
function centroidOf(section: SteelProfile): Vec2 {
  const known = centroids.get(section);
  if (known !== undefined) return known;
  const { outer, holes } = profileOutline(section);
  let [area, cx, cy] = [0, 0, 0];
  [outer, ...holes].forEach((ring, index) => {
    let [ringArea, rx, ry] = [0, 0, 0];
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % ring.length] as Vec2;
      const cross = a[0] * b[1] - b[0] * a[1];
      ringArea += cross / 2;
      rx += ((a[0] + b[0]) * cross) / 6;
      ry += ((a[1] + b[1]) * cross) / 6;
    });
    const sign = Math.sign(ringArea) * (index === 0 ? 1 : -1);
    area += sign * ringArea;
    cx += sign * rx;
    cy += sign * ry;
  });
  const snap = (value: number): number => (Math.abs(value) < 1e-9 ? 0 : value);
  const result: Vec2 = area > 0 ? [snap(cx / area), snap(cy / area)] : [0, 0];
  centroids.set(section, result);
  return result;
}

const isBuiltUp = (profile: SteelProfile): boolean => profile.family === 'WI' || profile.family === 'CAN';

/** @returns the reason a cardinal point cannot be used with the section, or null */
export function cardinalProblem(profile: SteelProfile, cardinalPoint: number): string | null {
  if (cardinalPoint >= 10 && isBuiltUp(profile))
    return `cardinal points 10-15 are not available for built-up sections (${profile.name}); use 1-9`;
  if (cardinalPoint === 15 && (profile.shape === 'U' || profile.shape === 'C' || profile.shape === 'L'))
    return `cardinal point 15 (shear centre) is tabulated only for sections symmetric about both axes (${profile.name} is a ${profile.shape} section)`;
  return null;
}

/** Position of the cardinal point of the (unmirrored) `section`, mm from the centre of its enclosing rectangle, x = width, y = depth. */
function pointOf(section: SteelProfile, cardinalPoint: number): Vec2 {
  const [x, y] = [section.b / 2, section.h / 2];
  const [cx, cy] = cardinalPoint >= 10 ? centroidOf(section) : [0, 0];
  switch (cardinalPoint) {
    case 10:
    case 15:
      return [cx, cy];
    case 11:
      return [-x, cy];
    case 12:
      return [cx, -y];
    case 13:
      return [x, cy];
    case 14:
      return [cx, y];
    default: {
      const column = (cardinalPoint - 1) % 3;
      const row = Math.floor((cardinalPoint - 1) / 3);
      return [(column - 1) * x, (row - 1) * y];
    }
  }
}

/** The cardinal point as placed (mirror reflects the point about the vertical axis with the section), mm from the centre of the enclosing rectangle. */
export function cardinalLocal(section: SteelProfile, cardinalPoint: number, mirror: boolean): Vec2 {
  const [x, y] = pointOf(section, cardinalPoint);
  return [mirror ? -x : x, y];
}

/** The outline reflected about the vertical axis (x -> -x, rings reversed so they keep their winding). */
export function mirrorOutline<T extends { outer: ReadonlyArray<Vec2>; holes: ReadonlyArray<ReadonlyArray<Vec2>> }>(outline: T): T {
  const flip = (ring: ReadonlyArray<Vec2>): Vec2[] => ring.map(([x, y]): Vec2 => [-x, y]).reverse();
  return { ...outline, outer: flip(outline.outer), holes: outline.holes.map(flip) };
}

/** The member's section outline as placed: mirrored when `mirror` is set (cardinal offset is applied to the axis by `memberCentre`). */
export const placedOutline = (section: SteelProfile, mirror: boolean): ReturnType<typeof profileOutline> =>
  mirror ? mirrorOutline(profileOutline(section)) : profileOutline(section);

/** The section centre line (axis shifted from the cardinal point to the centre of the enclosing rectangle), level-relative document units. */
export interface MemberCentre {
  readonly start: Vec3;
  readonly end: Vec3;
  /** True when the cardinal point is not the centre (the axis differs from the centre line). */
  readonly offset: boolean;
}

/** The centre line of `member`: its axis unchanged for cardinal point 5, an unknown section or a zero axis. */
export const memberCentre = (doc: Pick<CadDocument, 'units'>, member: SteelMemberElement): MemberCentre =>
  memberCentreScaled(fromMm(doc, 1), member);

/** `memberCentre` with the document length of one millimetre given directly (the IFC writer has no document). */
export function memberCentreScaled(factor: number, member: SteelMemberElement): MemberCentre {
  const shifts = cardinalShifts(factor, member, 'centre');
  return shifts === null
    ? { start: member.start, end: member.end, offset: false }
    : { start: add3(member.start, shifts[0]), end: add3(member.end, shifts[1]), offset: true };
}

/**
 * Vectors from the axis end points to the section centroid line, in the unit of `factor` (millimetres with factor 1; global axes), or null for cardinal point 5 / an unknown section / a zero axis. The analysis export
 * (export_analysis_model) writes them as the rigid link between its nodes (on the axis) and the member's structural line.
 */
export const centroidLinkScaled = (factor: number, member: SteelMemberElement): readonly [Vec3, Vec3] | null =>
  cardinalShifts(factor, member, 'centroid');

/** Shifts of the two axis ends to the centre of the enclosing rectangle or to the centroid; null when the cardinal point is the centre. */
function cardinalShifts(factor: number, member: SteelMemberElement, target: 'centre' | 'centroid'): readonly [Vec3, Vec3] | null {
  const cardinalPoint = member.cardinalPoint ?? CARDINAL_CENTRE;
  const profile = findProfile(member.profile);
  const frame = sweepFrame(member.start, member.end, member.roll);
  if (cardinalPoint === CARDINAL_CENTRE || profile === undefined || frame === null) return null;
  const mirror = member.mirror === true;
  const shift = (section: SteelProfile): Vec3 => {
    const [px, py] = cardinalLocal(section, cardinalPoint, mirror);
    const [tx, ty] = target === 'centre' ? [0, 0] : cardinalLocal(section, 10, mirror);
    return add3(scale3(frame.u, (tx - px) * factor), scale3(frame.v, (ty - py) * factor));
  };
  const [first, last] = profile.taper === undefined ? [profile, profile] : [profile.taper.start, profile.taper.end];
  return [shift(first), shift(last)];
}
