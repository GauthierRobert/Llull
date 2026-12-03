/** Wall placement justification (S3P-STR-07): the drawn path lies on the left face, the centre or the right face of the wall; the stored start / end stay the wall centreline. */

import type { Vec2 } from '@core/model/types';
import type { WallElement, WallJustification } from '@aec/building/types';
import { z } from '@core/commands/schema';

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

/**
 * The path moved by `shift` to the right with mitred corners (the offset lines of consecutive segments meet), open or closed.
 * @invariant a collinear or reversing joint keeps the plain shifted vertex; zero-length segments are left to the caller's validation
 */
export function offsetChain(points: ReadonlyArray<Vec2>, closed: boolean, shift: number): Vec2[] {
  if (shift === 0) return points.map((point) => [point[0], point[1]]);
  const count = points.length;
  const segment = (index: number): { a: Vec2; n: Vec2 } | null => {
    const from = points[index] as Vec2;
    const to = points[(index + 1) % count] as Vec2;
    const n = rightNormal(from, to);
    return n === null ? null : { a: [from[0] + n[0] * shift, from[1] + n[1] * shift], n };
  };
  return points.map((point, index): Vec2 => {
    const before = index > 0 || closed ? segment((index - 1 + count) % count) : null;
    const after = index < count - 1 || closed ? segment(index) : null;
    const [first, second] = [before ?? after, after ?? before];
    if (first === null || second === null) return [point[0], point[1]];
    const sum: Vec2 = [first.n[0] + second.n[0], first.n[1] + second.n[1]];
    const along = first.n[0] * second.n[0] + first.n[1] * second.n[1];
    const reversing = 1 + along < 1e-9;
    if (before === null || after === null || reversing) return [point[0] + first.n[0] * shift, point[1] + first.n[1] * shift];
    const miter = shift / (1 + along);
    return [point[0] + sum[0] * miter, point[1] + sum[1] * miter];
  });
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
