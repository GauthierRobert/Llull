/** Wall placement justification (S3P-STR-07): the drawn path lies on the left face, the centre or the right face of the wall; the stored start / end stay the wall centreline. */

import type { Vec2 } from '@core/model/types';
import type { WallElement, WallJustification, WallVerticalReference } from '@aec/building/types';
import { z } from '@core/commands/schema';
import { isRecord } from '@lib/isRecord';

export const WALL_JUSTIFICATIONS = ['left', 'center', 'right'] as const satisfies ReadonlyArray<WallJustification | 'center'>;

export const justificationSchema = z.enum(WALL_JUSTIFICATIONS);

export const JUSTIFICATION_TEXT =
  'Placement of the path on the wall (Smart 3D Place Wall justification): "center" (default) = the path is the wall centerline; "left" / "right" = the path is the LEFT / RIGHT face looking from its start to its end, so the wall body lies to the right / left of it. ' +
  'The stored start / end remain the centerline (shifted by half the thickness); a later thickness or build-up change keeps the placement line fixed.';

/** Distance from the placement line to the centreline, positive to the right of the path direction. */
export const centrelineShift = (justification: WallJustification | undefined, thickness: number): number =>
  justification === 'left' ? thickness / 2 : justification === 'right' ? -thickness / 2 : 0;

const rightNormal = (from: Vec2, to: Vec2): Vec2 | null => {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  return length > 0 ? [(to[1] - from[1]) / length, -(to[0] - from[0]) / length] : null;
};

/** 1 + cos of the angle between segment normals below which a mitre is refused: the mitre length is sqrt(2 / (1 + cos)) x the shift, 4 x at 0.125 (interior angle about 29 degrees). */
const SHARPEST_MITRE = 0.125;

/**
 * The path moved by `shift` to the right with mitred corners (the offset lines of consecutive segments meet), open or closed.
 * @invariant a collinear joint keeps the plain shifted vertex; a corner sharper than SHARPEST_MITRE (incl. a reversal) gives null (the mitre would exceed 4 x the shift); zero-length segments are left to the caller's validation
 */
export function offsetChain(points: ReadonlyArray<Vec2>, closed: boolean, shift: number): Vec2[] | null {
  if (shift === 0) return points.map((point) => [point[0], point[1]]);
  const count = points.length;
  const segment = (index: number): { a: Vec2; n: Vec2 } | null => {
    const from = points[index] as Vec2;
    const to = points[(index + 1) % count] as Vec2;
    const n = rightNormal(from, to);
    return n === null ? null : { a: [from[0] + n[0] * shift, from[1] + n[1] * shift], n };
  };
  const moved = points.map((point, index): Vec2 | null => {
    const before = index > 0 || closed ? segment((index - 1 + count) % count) : null;
    const after = index < count - 1 || closed ? segment(index) : null;
    const [first, second] = [before ?? after, after ?? before];
    if (first === null || second === null) return [point[0], point[1]];
    const sum: Vec2 = [first.n[0] + second.n[0], first.n[1] + second.n[1]];
    const along = first.n[0] * second.n[0] + first.n[1] * second.n[1];
    if (before === null || after === null) return [point[0] + first.n[0] * shift, point[1] + first.n[1] * shift];
    if (1 + along < SHARPEST_MITRE) return null;
    const miter = shift / (1 + along);
    return [point[0] + sum[0] * miter, point[1] + sum[1] * miter];
  });
  return moved.some((point) => point === null) ? null : (moved as Vec2[]);
}

/** The centreline ends after a thickness / justification change that keeps the placement line where it was. */
export function heldPlacement(
  wall: WallElement,
  thickness: number,
  justification: WallJustification | undefined,
): { start: Vec2; end: Vec2 } {
  const n = rightNormal(wall.start, wall.end);
  if (n === null) return { start: wall.start, end: wall.end };
  const delta = centrelineShift(justification, thickness) - centrelineShift(wall.justification, wall.thickness);
  return {
    start: [wall.start[0] + n[0] * delta, wall.start[1] + n[1] * delta],
    end: [wall.end[0] + n[0] * delta, wall.end[1] + n[1] * delta],
  };
}

/** @returns the load-validation message for a stored `justification`, or null */
export function justificationError(key: string, value: unknown): string | null {
  return value === undefined || value === 'left' || value === 'right'
    ? null
    : `building element ${key}: justification must be left or right`;
}

/**
 * Placement of a wall after update_wall: the justification (center clears it), and the centreline ends, which keep the placement line when start / end are not given.
 * @returns `held` = the centreline moved to keep the placement line
 */
export function placementUpdate(
  wall: WallElement,
  change: {
    start: Vec2 | undefined;
    end: Vec2 | undefined;
    thickness: number | undefined;
    justification: 'left' | 'center' | 'right' | undefined;
  },
): { justification: WallJustification | undefined; start: Vec2; end: Vec2; held: boolean } {
  const justification =
    change.justification === undefined ? wall.justification : change.justification === 'center' ? undefined : change.justification;
  const held = heldPlacement(wall, change.thickness ?? wall.thickness, justification);
  const free = change.start === undefined && change.end === undefined;
  const start = change.start ?? (change.end === undefined ? held.start : wall.start);
  const end = change.end ?? (change.start === undefined ? held.end : wall.end);
  return {
    justification,
    start,
    end,
    held:
      free &&
      (held.start[0] !== wall.start[0] || held.start[1] !== wall.start[1] || held.end[0] !== wall.end[0] || held.end[1] !== wall.end[1]),
  };
}

export const WALL_VERTICAL_REFERENCES = ['bottom', 'middle', 'top'] as const;
export const verticalReferenceSchema = z.enum(WALL_VERTICAL_REFERENCES);
export const VERTICAL_REFERENCE_TEXT =
  'Which part of the wall height the elevation (level + baseOffset) names: "bottom" (default), "middle" or "top". Together with justification (left / center / right) this gives the 3 x 3 = 9 placement positions of the wall section on its path (the cardinal points 1-9 of a member section: bottom-left 1 ... top-right 9). The reference is held when the height or tilt changes.';

/** Bounds shared by the commands and the load validation: tilt from the vertical, degrees. */
export const WALL_TILT_MAX_DEG = 80;

/** Share of the wall height (measured along the plane) below the placement elevation. */
const verticalShare = (reference: WallVerticalReference | undefined): number =>
  reference === 'top' ? 1 : reference === 'middle' ? 0.5 : 0;

/** Vertical rise of a wall of `height` along its plane leaning `tilt` degrees from the vertical. */
export const riseOf = (height: number, tilt: number | undefined): number =>
  tilt === undefined ? height : height * Math.cos((tilt * Math.PI) / 180);

/** Horizontal reach of the top of a wall on an inclined plane beyond its base line, document units (0 for a vertical wall). */
export const leanOf = (wall: Pick<WallElement, 'height' | 'tilt'>): number =>
  wall.tilt === undefined ? 0 : Math.abs(wall.height * Math.sin((wall.tilt * Math.PI) / 180));

/** `baseOffset` (the bottom of the wall) that puts the placement elevation `elevation` on the chosen part of the wall. */
export const baseFor = (
  elevation: number,
  reference: WallVerticalReference | undefined,
  height: number,
  tilt: number | undefined,
): number => elevation - verticalShare(reference) * riseOf(height, tilt);

/** The placement elevation of a wall (what its vertical reference names). */
export const placementElevation = (wall: Pick<WallElement, 'baseOffset' | 'height' | 'verticalReference' | 'tilt'>): number =>
  wall.baseOffset + verticalShare(wall.verticalReference) * riseOf(wall.height, wall.tilt);

/**
 * The tilt (degrees) of the plane through the base line of a wall that has the unit-less `normal` [x, y, z]; plane normals must be perpendicular to the path.
 * @failure normal not perpendicular to the path / vertical / zero -> reason string
 */
export function tiltFromNormal(direction: Vec2, normal: ReadonlyArray<number>): number | string {
  const [nx, ny, nz] = [Number(normal[0]), Number(normal[1]), Number(normal[2])];
  const length = Math.hypot(nx, ny, nz);
  if (!(length > 0)) return 'planeNormal must be a non-zero [x, y, z]';
  if (Math.abs((nx * direction[0] + ny * direction[1]) / length) > 1e-6)
    return 'planeNormal must be perpendicular to the wall path (the plane contains the base line)';
  const toLeft = (-direction[1] * nx + direction[0] * ny) / length;
  const degrees = (Math.atan2(nz / length, -toLeft) * 180) / Math.PI;
  const tilt = Math.abs(degrees) > 90 ? degrees - Math.sign(degrees) * 180 : degrees;
  return Math.abs(tilt) > WALL_TILT_MAX_DEG
    ? `the plane leans ${tilt.toFixed(1)} degrees from the vertical; at most ${WALL_TILT_MAX_DEG}`
    : Math.abs(tilt) < 1e-9
      ? 0
      : tilt;
}

/** @returns the load-validation messages for stored `verticalReference` and `tilt` */
export function placementFieldErrors(key: string, element: Record<string, unknown>, elements: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const reference = element['verticalReference'];
  if (reference !== undefined && reference !== 'middle' && reference !== 'top')
    errors.push(`building element ${key}: verticalReference must be middle or top`);
  const tilt = element['tilt'];
  if (tilt !== undefined && !(typeof tilt === 'number' && Number.isFinite(tilt) && tilt !== 0 && Math.abs(tilt) <= WALL_TILT_MAX_DEG))
    errors.push(`building element ${key}: tilt must be a number, not 0, at most ${WALL_TILT_MAX_DEG} degrees`);
  if (typeof tilt === 'number' && tilt !== 0) {
    if (element['justification'] !== undefined) errors.push(`building element ${key}: a tilted wall has no left / right justification`);
    const hosted = Object.values(elements).some(
      (other) => isRecord(other) && (other['category'] === 'door' || other['category'] === 'window') && other['hostId'] === key,
    );
    if (hosted) errors.push(`building element ${key}: a tilted wall hosts no doors or windows`);
  }
  return errors;
}

/**
 * The tilt a draw_walls call asks for: degrees (undefined = vertical walls) or the refusal.
 * @failure tilt with a left / right justification, tiltDegrees together with planeNormal, planeNormal on a chain, out-of-range tilt -> reason
 */
export function resolveTilt(
  options: {
    justification?: 'left' | 'center' | 'right' | undefined;
    tiltDegrees?: number | undefined;
    planeNormal?: ReadonlyArray<number> | undefined;
  },
  path: ReadonlyArray<Vec2>,
  closed: boolean,
): number | undefined | string {
  const { tiltDegrees, planeNormal } = options;
  if (tiltDegrees === undefined && planeNormal === undefined) return undefined;
  if (tiltDegrees !== undefined && planeNormal !== undefined) return 'give tiltDegrees or planeNormal, not both';
  if (options.justification === 'left' || options.justification === 'right') return 'a tilted wall has no left / right justification';
  if (tiltDegrees !== undefined)
    return Math.abs(tiltDegrees) > WALL_TILT_MAX_DEG ? `tiltDegrees must be within ±${WALL_TILT_MAX_DEG}` : tiltDegrees;
  const [from, to] = [path[0], path[1]];
  if (path.length !== 2 || closed || from === undefined || to === undefined)
    return 'planeNormal needs exactly two points (one wall) and closed false';
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  return length > 0
    ? tiltFromNormal([(to[0] - from[0]) / length, (to[1] - from[1]) / length], planeNormal as ReadonlyArray<number>)
    : 'zero-length path';
}
