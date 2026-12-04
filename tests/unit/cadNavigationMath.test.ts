import { describe, expect, it } from 'vitest';
import {
  type CameraPose,
  MAX_VIEW_DISTANCE,
  POLAR_MARGIN,
  ZOOM_STEP_PER_NOTCH,
  orbitAboutPivot,
  panBy,
  rayPlaneIntersection,
  retargetAtDepth,
  wheelPixels,
  zoomAbout,
  zoomScale,
  flyPose,
  flySpeed,
  lookAround,
} from '@ui/viewport/3d/navigation/cadNavigationMath';
import { BOOST_FACTOR, NO_INPUT } from '@ui/viewport/3d/navigation/navigationMath';

type Vec3 = readonly [number, number, number];

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const direction = (pose: CameraPose): [number, number, number] => {
  const d = distance(pose.target, pose.position);
  return [(pose.target[0] - pose.position[0]) / d, (pose.target[1] - pose.position[1]) / d, (pose.target[2] - pose.position[2]) / d];
};
const expectVec = (actual: Vec3, expected: Vec3, digits = 6): void => {
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i] ?? Number.NaN, digits));
};

const HEIGHT = 800;
/** Eye on -Y looking toward +Y at the origin: camera right is +X. */
const front: CameraPose = { position: [0, -10, 0], target: [0, 0, 0] };
const RIGHT: Vec3 = [1, 0, 0];

describe('orbitAboutPivot', () => {
  it('drag right swings the eye to the left of the model (yaw about +Z), keeping its distance to the pivot', () => {
    const turned = orbitAboutPivot(front, [0, 0, 0], HEIGHT / 4, 0, HEIGHT, RIGHT);
    expectVec(turned.position, [-10, 0, 0]);
    expectVec(turned.target, [0, 0, 0]);
  });

  it('drag down raises the eye to show the top, and never passes the pole', () => {
    const raised = orbitAboutPivot(front, [0, 0, 0], 0, HEIGHT / 8, HEIGHT, RIGHT);
    expect(raised.position[2]).toBeGreaterThan(0);
    expect(distance(raised.position, [0, 0, 0])).toBeCloseTo(10, 9);
    const overTheTop = orbitAboutPivot(front, [0, 0, 0], 0, HEIGHT * 2, HEIGHT, RIGHT);
    expect(Math.acos(overTheTop.position[2] / 10)).toBeCloseTo(POLAR_MARGIN, 9);
  });

  it('turns about an off-target pivot: the pivot stays fixed relative to eye and target', () => {
    const pivot: Vec3 = [5, 3, 2];
    const turned = orbitAboutPivot(front, pivot, 120, -70, HEIGHT, RIGHT);
    expect(distance(turned.position, pivot)).toBeCloseTo(distance(front.position, pivot), 9);
    expect(distance(turned.target, pivot)).toBeCloseTo(distance(front.target, pivot), 9);
    expect(distance(turned.position, turned.target)).toBeCloseTo(10, 9);
  });

  it('is scale-invariant: the same drag turns a kilometre site as far as a millimetre part', () => {
    const big: CameraPose = { position: [0, -1e6, 0], target: [0, 0, 0] };
    const small = orbitAboutPivot(front, [0, 0, 0], 100, 40, HEIGHT, RIGHT);
    const large = orbitAboutPivot(big, [0, 0, 0], 100, 40, HEIGHT, RIGHT);
    expectVec(direction(large), direction(small), 9);
  });

  it('still tilts from a straight top view (no horizontal forward) using the camera right axis', () => {
    const top: CameraPose = { position: [0, 0, 10], target: [0, 0, 0] };
    const tilted = orbitAboutPivot(top, [0, 0, 0], 0, -HEIGHT / 8, HEIGHT, RIGHT);
    expect(Number.isFinite(tilted.position[0])).toBe(true);
    expect(tilted.position[2]).toBeLessThan(10);
  });

  it('leaves the pose alone for a zero-height viewport', () => {
    expect(orbitAboutPivot(front, [0, 0, 0], 10, 10, 0, RIGHT)).toBe(front);
  });
});

describe('zoom', () => {
  it('one notch in brings the eye ZOOM_STEP_PER_NOTCH of the way to the anchor; out is the exact inverse', () => {
    expect(zoomScale(-100)).toBeCloseTo(1 - ZOOM_STEP_PER_NOTCH, 12);
    expect(zoomScale(-100) * zoomScale(100)).toBeCloseTo(1, 12);
  });

  it('keeps the anchor under the cursor: the view direction is unchanged and the anchor stays on the eye-anchor line', () => {
    const anchor: Vec3 = [2, 0, 1];
    const zoomed = zoomAbout(front, anchor, 0.5);
    expectVec(direction(zoomed), direction(front), 12);
    expect(distance(zoomed.position, anchor)).toBeCloseTo(distance(front.position, anchor) * 0.5, 9);
  });

  it('crosses scales at a constant pace and never reaches the anchor', () => {
    let pose: CameraPose = { position: [0, -1e6, 0], target: [0, 0, 0] };
    for (let notch = 0; notch < 62; notch++) pose = zoomAbout(pose, [0, 0, 0], zoomScale(-100));
    expect(distance(pose.position, [0, 0, 0])).toBeLessThan(1);
    expect(distance(pose.position, [0, 0, 0])).toBeGreaterThan(0);
  });

  it('stops zooming out at MAX_VIEW_DISTANCE and ignores a non-positive factor', () => {
    const far = zoomAbout(front, [0, 0, 0], 1e12);
    expect(distance(far.position, far.target)).toBeCloseTo(MAX_VIEW_DISTANCE, 0);
    expect(zoomAbout(front, [0, 0, 0], 0)).toBe(front);
    expect(zoomAbout(front, front.position, 0.5)).toBe(front);
  });

  it('normalises line / page wheel deltas and amplifies a trackpad pinch', () => {
    expect(wheelPixels(3, 1, false)).toBe(99);
    expect(wheelPixels(1, 2, false)).toBe(800);
    expect(wheelPixels(-10, 0, true)).toBe(-30);
  });
});

describe('pan and retarget', () => {
  it('translates eye and target so the grabbed point lands under the cursor', () => {
    const panned = panBy(front, [1, 0, 0], [3, 0, 2]);
    expectVec(panned.position, [-2, -10, -2]);
    expectVec(panned.target, [-2, 0, -2]);
  });

  it('intersects a ray with a plane only in front of the ray origin', () => {
    expectVec(rayPlaneIntersection([0, -10, 0], [0, 1, 0], [0, 0, 0], [0, 1, 0]) ?? [NaN, NaN, NaN], [0, 0, 0]);
    expect(rayPlaneIntersection([0, -10, 0], [0, -1, 0], [0, 0, 0], [0, 1, 0])).toBeNull();
    expect(rayPlaneIntersection([0, -10, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0])).toBeNull();
  });

  it('moves the target to the depth of the point under the cursor without turning the view', () => {
    const seated = retargetAtDepth(front, [4, -6, 1]);
    expectVec(seated.target, [0, -6, 0]);
    expectVec(seated.position, front.position);
    expect(retargetAtDepth(front, [0, -20, 0])).toBe(front);
  });
});

describe('first-person look and keys in the CAD view', () => {
  it('looks around from where the eye stands, keeping the target distance', () => {
    const turned = lookAround(front, 300, 0);
    expectVec(turned.position, front.position);
    expect(distance(turned.position, turned.target)).toBeCloseTo(10, 9);
    expect(turned.target[0]).toBeGreaterThan(0);
    const up = lookAround(front, 0, -200);
    expect(up.target[2]).toBeGreaterThan(0);
    expect(lookAround({ position: [1, 1, 1], target: [1, 1, 1] }, 10, 10)).toEqual({ position: [1, 1, 1], target: [1, 1, 1] });
  });

  it('paces travel by the depth looked at and the speed factor', () => {
    expect(flySpeed(front, 1)).toBeCloseTo(7.5, 9);
    expect(flySpeed(front, 2)).toBeCloseTo(15, 9);
  });

  it('moves eye and target together along the view, strafes level, rises along +Z, boosts with Shift', () => {
    const ahead = flyPose(front, { ...NO_INPUT, forward: 1 }, 1, 2);
    expectVec(ahead.position, [0, -8, 0]);
    expectVec(ahead.target, [0, 2, 0]);
    expectVec(flyPose(front, { ...NO_INPUT, strafe: 1 }, 1, 2).position, [2, -10, 0]);
    expectVec(flyPose(front, { ...NO_INPUT, rise: 1 }, 1, 2).position, [0, -10, 2]);
    expectVec(flyPose(front, { ...NO_INPUT, forward: 1, boost: true }, 1, 2).position, [0, -10 + 2 * BOOST_FACTOR, 0]);
    const diagonal = flyPose(front, { ...NO_INPUT, forward: 1, strafe: 1 }, 1, 2);
    expect(distance(diagonal.position, front.position)).toBeCloseTo(2, 9);
  });

  it('turns about the eye with the turn keys and keeps the view direction otherwise', () => {
    const turned = flyPose(front, { ...NO_INPUT, turn: 1 }, 0.5, 2);
    expectVec(turned.position, front.position);
    expect(turned.target[0]).toBeGreaterThan(0);
    expect(distance(turned.position, turned.target)).toBeCloseTo(10, 9);
    expectVec(direction(flyPose(front, { ...NO_INPUT, forward: 1 }, 1, 2)), direction(front));
  });

  it('moves nothing on a zero, negative or non-finite frame time or speed, or a degenerate pose', () => {
    const forward = { ...NO_INPUT, forward: 1 };
    expect(flyPose(front, forward, 0, 2)).toBe(front);
    expect(flyPose(front, forward, -1, 2)).toBe(front);
    expect(flyPose(front, forward, Number.NaN, 2)).toBe(front);
    expectVec(flyPose(front, forward, 1, Number.POSITIVE_INFINITY).position, front.position);
    const degenerate = { position: [0, 0, 0] as const, target: [0, 0, 0] as const };
    expect(flyPose(degenerate, forward, 1, 2)).toBe(degenerate);
  });

  it('strafes sideways even when looking straight down', () => {
    const top = { position: [0, 0, 10] as const, target: [0, 0, 0] as const };
    const moved = flyPose(top, { ...NO_INPUT, strafe: 1 }, 1, 1);
    expect(Math.hypot(moved.position[0], moved.position[1])).toBeCloseTo(1, 9);
    expect(moved.position[2]).toBeCloseTo(10, 9);
  });
});
