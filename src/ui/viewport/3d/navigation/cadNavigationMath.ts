// CAD-style orbit / zoom / pan as pure vector math (UI only, never a command). Every gesture moves the camera AND the orbit target
// together, so the view direction stays `target - camera` and OrbitControls' lookAt(target) never makes the view jump:
// - orbit turns both about a pivot (the surface under the cursor), +Z stays up;
// - zoom is a homothety centred on the point under the cursor: that point stays put, the step is proportional to its distance, so it
//   crosses millimetres to kilometres at the same pace and never stalls at the target;
// - pan translates both so the grabbed point stays under the cursor;
// - look (right drag) and the arrow / WASD keys move like a first-person game: the eye turns in place, or eye and target travel together.

import { type MoveInput, BOOST_FACTOR, anglesOfDirection, applyKeyTurn, applyMouseLook, lookDirection } from '@ui/viewModel/navigationMath';

type Vec3 = readonly [number, number, number];

/** Camera eye + orbit target, one coordinate space (render or world). */
export interface CameraPose {
  position: Vec3;
  target: Vec3;
}

/** One viewport height of drag turns the view by this many radians (OrbitControls' default rate). */
const ORBIT_RADIANS_PER_VIEWPORT = 2 * Math.PI;
/** The view direction never reaches the poles (straight up / down), where +Z-up yaw is undefined. */
export const POLAR_MARGIN = 1e-3;
/** A wheel notch (deltaY 100 px) brings the camera this fraction of the way to the point under the cursor. */
export const ZOOM_STEP_PER_NOTCH = 0.2;
/** A pixel-mode wheel delta per line / per page (deltaMode 1 / 2). */
const LINE_PIXELS = 33;
const PAGE_PIXELS = 800;
/** Pinch on a trackpad arrives as ctrl + wheel with small deltas: scaled up to feel like the wheel. */
const PINCH_GAIN = 3;
/** Zooming out stops once the camera is this far from the target (beyond it nothing is left to see). */
export const MAX_VIEW_DISTANCE = 1e9;
/** Zooming in stops this close to the point under the cursor, relative to the target distance (float precision). */
const MIN_ZOOM_RATIO = 1e-7;

const sub = (a: Vec3, b: Vec3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): [number, number, number] => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** Rodrigues rotation of `v` about the unit `axis`. */
function rotateAbout(v: Vec3, axis: Vec3, angle: number): [number, number, number] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const cross: Vec3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
  return [
    v[0] * cos + cross[0] * sin + axis[0] * dot * (1 - cos),
    v[1] * cos + cross[1] * sin + axis[1] * dot * (1 - cos),
    v[2] * cos + cross[2] * sin + axis[2] * dot * (1 - cos),
  ];
}

/** Polar angle of the eye seen from the target: 0 = straight above, π = straight below. */
function polarOf(pose: CameraPose): number {
  const offset = sub(pose.position, pose.target);
  const distance = length(offset);
  return distance === 0 ? Math.PI / 2 : Math.acos(Math.max(-1, Math.min(1, offset[2] / distance)));
}

/**
 * Turns the camera about `pivot` for a drag of (`dxPixels`, `dyPixels`) in a viewport `heightPixels` tall: drag right spins the model
 * right (yaw about world +Z), drag down tilts it to show more of its top. `rightAxis` is the camera's horizontal right vector (only used
 * for the tilt axis, so a straight top view still tilts the right way). The tilt is clamped short of the poles.
 */
export function orbitAboutPivot(
  pose: CameraPose,
  pivot: Vec3,
  dxPixels: number,
  dyPixels: number,
  heightPixels: number,
  rightAxis: Vec3,
): CameraPose {
  if (heightPixels <= 0) return pose;
  const yaw = (-ORBIT_RADIANS_PER_VIEWPORT * dxPixels) / heightPixels;
  const polar = polarOf(pose);
  const wantedPolar = polar - (ORBIT_RADIANS_PER_VIEWPORT * dyPixels) / heightPixels;
  const tilt = Math.max(POLAR_MARGIN, Math.min(Math.PI - POLAR_MARGIN, wantedPolar)) - polar;
  const up: Vec3 = [0, 0, 1];
  const horizontalRight: Vec3 = [rightAxis[0], rightAxis[1], 0];
  const rightLength = length(horizontalRight);
  const tiltAxis: Vec3 = rightLength > 1e-9 ? scale(horizontalRight, 1 / rightLength) : [1, 0, 0];
  const turn = (point: Vec3): [number, number, number] => {
    const tilted = rotateAbout(sub(point, pivot), tiltAxis, tilt);
    return add(pivot, rotateAbout(tilted, up, yaw));
  };
  return { position: turn(pose.position), target: turn(pose.target) };
}

/** A wheel event's vertical delta in pixels, whatever its unit; positive = zoom out (away from the scene). */
export function wheelPixels(deltaY: number, deltaMode: number, pinch: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * LINE_PIXELS : deltaMode === 2 ? deltaY * PAGE_PIXELS : deltaY;
  return pinch ? pixels * PINCH_GAIN : pixels;
}

/** Distance scale of one wheel delta: < 1 zooms in, > 1 zooms out; one notch in = 1 - ZOOM_STEP_PER_NOTCH. */
export function zoomScale(wheelDeltaPixels: number): number {
  return Math.exp((-Math.log(1 - ZOOM_STEP_PER_NOTCH) * wheelDeltaPixels) / 100);
}

/**
 * Zooms by `factor` about `anchor` (the point under the cursor): eye and target both move toward (factor < 1) or away from it, so the
 * anchor stays under the cursor and the view direction is unchanged. Clamped so the eye neither reaches the anchor nor flies off.
 */
export function zoomAbout(pose: CameraPose, anchor: Vec3, factor: number): CameraPose {
  const eyeOffset = sub(pose.position, anchor);
  const anchorDistance = length(eyeOffset);
  const viewDistance = length(sub(pose.position, pose.target));
  if (anchorDistance === 0 || viewDistance === 0 || !(factor > 0)) return pose;
  const minFactor = (MIN_ZOOM_RATIO * Math.max(viewDistance, anchorDistance)) / anchorDistance;
  const maxFactor = MAX_VIEW_DISTANCE / viewDistance;
  const applied = Math.max(Math.min(factor, Math.max(maxFactor, 1)), Math.min(minFactor, 1));
  return { position: add(anchor, scale(eyeOffset, applied)), target: add(anchor, scale(sub(pose.target, anchor), applied)) };
}

/** Where a ray from `origin` along `direction` meets the plane through `planePoint` facing `normal` (null when parallel or behind). */
export function rayPlaneIntersection(origin: Vec3, direction: Vec3, planePoint: Vec3, normal: Vec3): [number, number, number] | null {
  const denominator = direction[0] * normal[0] + direction[1] * normal[1] + direction[2] * normal[2];
  if (Math.abs(denominator) < 1e-12) return null;
  const toPlane = sub(planePoint, origin);
  const t = (toPlane[0] * normal[0] + toPlane[1] * normal[1] + toPlane[2] * normal[2]) / denominator;
  return t > 0 ? add(origin, scale(direction, t)) : null;
}

/** Translates eye and target by `from - to`: the point grabbed at `from` lands where the cursor ray now meets its plane (`to`). */
export function panBy(pose: CameraPose, from: Vec3, to: Vec3): CameraPose {
  const shift = sub(from, to);
  return { position: add(pose.position, shift), target: add(pose.target, shift) };
}

/**
 * Moves the target along the view axis to the depth of `point` (the surface under the cursor): the view does not change, but the
 * target (near/far clipping, the empty-space zoom / pan plane) now sits where the user is looking. Unchanged for a point behind the eye.
 */
export function retargetAtDepth(pose: CameraPose, point: Vec3): CameraPose {
  const forward = sub(pose.target, pose.position);
  const distance = length(forward);
  if (distance === 0) return pose;
  const toPoint = sub(point, pose.position);
  const depth = (toPoint[0] * forward[0] + toPoint[1] * forward[1] + toPoint[2] * forward[2]) / distance;
  return depth > 0 ? { position: pose.position, target: add(pose.position, scale(forward, depth / distance)) } : pose;
}

/** Double-click focus: the eye comes this fraction of its distance closer to the clicked point. */
export const FOCUS_DISTANCE_RATIO = 0.5;
/** Key travel per second, as a fraction of the eye-to-target distance (the depth the user is looking at sets the pace). */
const FLY_DISTANCE_PER_SECOND = 0.75;

/** Looks around from where the eye stands (a first-person mouse look): the target turns about the eye, its distance is kept. */
export function lookAround(pose: CameraPose, dxPixels: number, dyPixels: number): CameraPose {
  const offset = sub(pose.target, pose.position);
  const distance = length(offset);
  if (distance === 0) return pose;
  const angles = applyMouseLook(anglesOfDirection(offset), dxPixels, dyPixels);
  return { position: pose.position, target: add(pose.position, scale(lookDirection(angles), distance)) };
}

/** Key travel speed (units per second) at this pose, times the user's speed factor. */
export function flySpeed(pose: CameraPose, speedFactor: number): number {
  return length(sub(pose.target, pose.position)) * FLY_DISTANCE_PER_SECOND * speedFactor;
}

/**
 * One frame of key navigation in the CAD view: left / right turn the view about the eye (world +Z), forward / back travel along the
 * view, strafe along its horizontal right, rise along world +Z. Eye and target move together, so the depth looked at (and the pace) is
 * kept. `speed` in units per second; a non-finite or negative `dt` moves nothing.
 */
export function flyPose(pose: CameraPose, input: MoveInput, dt: number, speed: number): CameraPose {
  const seconds = Number.isFinite(dt) ? Math.max(dt, 0) : 0;
  const offset = sub(pose.target, pose.position);
  const distance = length(offset);
  if (distance === 0 || seconds === 0) return pose;
  const angles = applyKeyTurn(anglesOfDirection(offset), input, seconds);
  const forward = input.turn === 0 ? scale(offset, 1 / distance) : lookDirection(angles);
  const horizontal = Math.hypot(forward[0], forward[1]);
  const right: Vec3 =
    horizontal > 1e-9 ? [forward[1] / horizontal, -forward[0] / horizontal, 0] : [Math.cos(angles.yaw), -Math.sin(angles.yaw), 0];
  const wish = add(add(scale(forward, input.forward), scale(right, input.strafe)), [0, 0, input.rise]);
  const wishLength = length(wish);
  const travel = Number.isFinite(speed) && speed > 0 ? speed * (input.boost ? BOOST_FACTOR : 1) * seconds : 0;
  const step = wishLength === 0 ? ([0, 0, 0] as const) : scale(wish, travel / Math.max(wishLength, 1));
  const position = add(pose.position, step);
  return { position, target: add(position, scale(forward, distance)) };
}

/** The pose that looks at `point` from `FOCUS_DISTANCE_RATIO` of the current distance, from the same side. */
export function focusPose(pose: CameraPose, point: Vec3): CameraPose {
  return { position: add(point, scale(sub(pose.position, point), FOCUS_DISTANCE_RATIO)), target: [point[0], point[1], point[2]] };
}

/** Linear blend of two poses, `t` clamped to [0, 1]. */
export function glidePose(from: CameraPose, to: CameraPose, t: number): CameraPose {
  const k = Math.min(1, Math.max(0, t));
  if (k === 0) return from;
  if (k === 1) return to;
  const lerp = (a: Vec3, b: Vec3): [number, number, number] => add(a, scale(sub(b, a), k));
  return { position: lerp(from.position, to.position), target: lerp(from.target, to.target) };
}
