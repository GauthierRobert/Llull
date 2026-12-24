// Near / far planes of the 3D camera. Depth precision is set by the near plane (error ≈ z² / (near · 2^24)), so near is pushed out as far as
// the model allows: towards the model's bounding box when the eye is outside it (any overview of a site), but never past a twentieth of the
// target distance, because not all that is drawn lies in those bounds (ground grid, load arrows, flow domain, array members; point clouds do, useDrawnBounds);
// inside the box a fixed, smaller fraction of the target distance. With near = d / 2000 alone, a plant seen from 1 km resolved depth to ~12 cm and its pavings and roads, laid a few
// millimetres over the ground, flickered in stripes as the view moved.

type Vec3 = readonly [number, number, number];

export interface ClipBounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface ClippingRange {
  readonly near: number;
  readonly far: number;
}

/** Near never below this fraction of the target distance. */
const MIN_NEAR_RATIO = 1 / 2000;
/** Far is this many target distances away (the horizon of a terrain seen at grazing angles). */
const FAR_RATIO = 2000;
/** Near never above this fraction of the target distance. */
const MAX_NEAR_RATIO = 1 / 20;
/** Near stops this fraction short of the model's bounding box, so its closest face is never cut. */
const BOUNDS_NEAR_MARGIN = 0.8;
const ABSOLUTE_MIN_NEAR = 1e-3;
const ABSOLUTE_MIN_FAR = 1e3;

/** Distance from `point` to the box (0 inside it). */
export function distanceToBounds(point: Vec3, bounds: ClipBounds): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const value = point[axis] ?? 0;
    const below = (bounds.min[axis] ?? 0) - value;
    const above = value - (bounds.max[axis] ?? 0);
    const gap = Math.max(below, above, 0);
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

/** `targetDistance` = eye to orbit target; `eye` and `bounds` in one space (null bounds = empty document). */
export function clippingRange(targetDistance: number, eye: Vec3, bounds: ClipBounds | null): ClippingRange {
  const fallbackNear = Math.max(targetDistance * MIN_NEAR_RATIO, ABSOLUTE_MIN_NEAR);
  const outside = bounds === null ? 0 : distanceToBounds(eye, bounds);
  const near = Math.max(fallbackNear, Math.min(outside * BOUNDS_NEAR_MARGIN, targetDistance * MAX_NEAR_RATIO));
  const farthestCorner = bounds === null ? 0 : farthestCornerDistance(eye, bounds);
  const far = Math.max(targetDistance * FAR_RATIO, ABSOLUTE_MIN_FAR, near * 10, farthestCorner * 1.01);
  return { near, far };
}

function farthestCornerDistance(eye: Vec3, bounds: ClipBounds): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const value = eye[axis] ?? 0;
    const gap = Math.max(Math.abs(value - (bounds.min[axis] ?? 0)), Math.abs(value - (bounds.max[axis] ?? 0)));
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

/** True when the planes moved enough (> 10 %) to be worth a projection update. */
export function clippingChanged(previous: ClippingRange | null, next: ClippingRange): boolean {
  if (previous === null) return true;
  return Math.abs(next.near - previous.near) > previous.near * 0.1 || Math.abs(next.far - previous.far) > previous.far * 0.1;
}
