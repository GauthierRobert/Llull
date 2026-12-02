/**
 * Free 6-DOF bodies. The six coordinates of a free body are (tx, ty, tz) the world translation of its centre of mass from the start pose and
 * (rx, ry, rz) three rotations about its own x, y, z axes applied in that order (intrinsic) on the chart base `chart.base`. Velocities: the
 * first three are the world-axis linear velocity of the centre of mass, the last three the chart angle rates.
 *
 * Singularity-free by re-centring: after every accepted integrator step `recentreFreeBodies` folds the three angles into `chart.base`
 * (re-orthonormalised through a unit quaternion), zeroes them and sets their rates to the angular velocity in BODY axes, which is
 * MuJoCo's free-joint convention (world linear, body angular). Inside a step the angles are small, so the chart stays far from its singularity
 * (ry = ±90°; the position projection of loops, couplings or stuck friction may move them a little after the fold: refolded at once only with loops, else by the next step's fold), and Dormand-Prince error control acts on three independent angles: no unit-norm constraint to fight.
 */

import { type M3, type V3, ZERO3, at, quaternionOf, rotation, transpose3 } from './linalg';
import { add3, cross3, scale3 } from '@lib/vec3';
import { applyMat3, mulMat3 } from '@lib/axisRotation';
import type { FreeChart, Tree } from './tree';

const BODY_AXES: readonly V3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export interface FreeKin {
  readonly x: V3;
  readonly rotation: M3;
  readonly v: V3;
  readonly w: V3;
  readonly a: V3;
  readonly alpha: V3;
  /** Axes of the six coordinates, world (3 translations then the 3 rotation axes in the chart at the current angles). */
  readonly axes: readonly V3[];
}

const vec = (values: ArrayLike<number>, first: number): V3 => [at(values, first), at(values, first + 1), at(values, first + 2)];

/** Kinematics of the free body whose first coordinate is `first`, centre of mass at `com0` in the start pose. */
export function freeKinematics(
  chart: FreeChart,
  com0: V3,
  first: number,
  q: ArrayLike<number>,
  qd: ArrayLike<number>,
  qdd: ArrayLike<number>,
): FreeKin {
  let turned = chart.base;
  let w = ZERO3;
  let alpha = ZERO3;
  const axes: V3[] = [...BODY_AXES];
  BODY_AXES.forEach((body, i) => {
    const c = first + 3 + i;
    const axis = applyMat3(turned, body);
    axes.push(axis);
    const spin = scale3(axis, at(qd, c));
    alpha = add3(add3(alpha, scale3(axis, at(qdd, c))), cross3(w, spin));
    w = add3(w, spin);
    turned = mulMat3(rotation(axis, at(q, c)), turned);
  });
  return { x: add3(com0, vec(q, first)), rotation: turned, v: vec(qd, first), w, a: vec(qdd, first), alpha, axes };
}

/** Rotation matrix of the unit quaternion [w, x, y, z] (normalised first). */
function matrixOf(quaternion: readonly [number, number, number, number]): M3 {
  const norm = Math.hypot(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
  const [w, x, y, z] = [quaternion[0] / norm, quaternion[1] / norm, quaternion[2] / norm, quaternion[3] / norm];
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y),
  ];
}

/** Folds the chart angles of every free body of `tree` into its chart base, in place on the state `y` = [q, qd] of `n` coordinates each. */
export function recentreFreeBodies(tree: Tree, y: number[]): void {
  const n = tree.coordinates.length;
  for (const body of tree.bodies) {
    if (body.chart === undefined) continue;
    const first = body.coordinate + 3;
    const angles = vec(y, first);
    if (angles.every((angle) => angle === 0)) continue;
    const kin = freeKinematics(body.chart, body.com0, body.coordinate, y.slice(0, n), y.slice(n, 2 * n), new Array<number>(n).fill(0));
    const base = matrixOf(quaternionOf(kin.rotation));
    const bodyRates = applyMat3(transpose3(base), kin.w);
    body.chart.base = base;
    bodyRates.forEach((rate, i) => {
      y[first + i] = 0;
      y[n + first + i] = rate;
    });
  }
}
