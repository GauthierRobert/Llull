/**
 * Mass of a pivoting wing (13 FLT M4b, FLT-D50): the wing is a mass-property contribution of the vehicle body that turns about the surface's
 * spanwise pivot axis. Pure kinematics and Newton-Euler algebra: the vehicle's inertia and centre of mass at a pivot angle, the gravity torque of
 * the displaced wing mass, and the reaction (force + moment) the hinge carries.
 */

import type { Quaternion, Vec3 } from '@core/model/vectors';
import { add3, cross3, dot3, scale3, sub3 } from '@lib/vec3';
import type { Inertia3 } from './controller';
import { rotate, rotateInverse } from './frames';

const RAD = Math.PI / 180;

/**
 * The pivoting mass of an aero surface, as stored (document units for points).
 * @invariant massKg > 0 and smaller than the mass of the body; the body's own mass, centre of mass and inertia already include the wing at pivot 0 (the modelled pose)
 * @invariant inertiaKgM2 is the principal inertia of the wing about its own centre of mass, principal axes = body axes at pivot 0
 * @invariant the pivot axis is the spanwise axis (flow-frame y) of the surface through axisPoint; positive angles are nose up (right-handed about that axis)
 */
export interface PivotBody {
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  readonly inertiaKgM2: Vec3;
  readonly axisPoint: Vec3;
}

/** A pivoting mass compiled for a run: metres, body axes, relative to the vehicle's centre of mass (hinge) or to the hinge (centre). */
export interface HingeRuntime {
  readonly massKg: number;
  /** Unit pivot axis, body axes. */
  readonly axis: Vec3;
  /** Hinge point minus the vehicle centre of mass, m. */
  readonly hinge: Vec3;
  /** Wing centre of mass minus the hinge point at pivot 0, m. */
  readonly centre: Vec3;
  readonly inertia: Vec3;
}

/** Rotation of `v` by `deg` about the unit `axis` (right-handed, Rodrigues). */
export function turn(axis: Vec3, deg: number, v: Vec3): Vec3 {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  return add3(add3(scale3(v, c), scale3(cross3(axis, v), s)), scale3(axis, dot3(axis, v) * (1 - c)));
}

/** Wing centre of mass minus the vehicle's centre of mass at pivot angle `deg`, body axes, m. */
const wingCentre = (h: HingeRuntime, deg: number): Vec3 => add3(h.hinge, turn(h.axis, deg, h.centre));

type Matrix = readonly [Vec3, Vec3, Vec3];
const ZERO: Matrix = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const addM = (a: Matrix, b: Matrix, k = 1): Matrix => [
  add3(a[0], scale3(b[0], k)),
  add3(a[1], scale3(b[1], k)),
  add3(a[2], scale3(b[2], k)),
];

/** Parallel-axis term m (|d|² I − d dᵀ). */
const offsetTerm = (mass: number, d: Vec3): Matrix => {
  const dd = dot3(d, d);
  return [
    [mass * (dd - d[0] * d[0]), -mass * d[0] * d[1], -mass * d[0] * d[2]],
    [-mass * d[1] * d[0], mass * (dd - d[1] * d[1]), -mass * d[1] * d[2]],
    [-mass * d[2] * d[0], -mass * d[2] * d[1], mass * (dd - d[2] * d[2])],
  ];
};

/** Q diag(d) Qᵀ with Q the rotation by `deg` about `axis`: the principal inertia of the wing turned with the pivot, body axes. */
function turnedInertia(axis: Vec3, deg: number, d: Vec3): Matrix {
  const columns: Vec3[] = [turn(axis, deg, [1, 0, 0]), turn(axis, deg, [0, 1, 0]), turn(axis, deg, [0, 0, 1])];
  return columns.reduce<Matrix>((sum, q, i) => {
    const w = d[i] as number;
    return addM(sum, [scale3(q, w * q[0]), scale3(q, w * q[1]), scale3(q, w * q[2])]);
  }, ZERO);
}

export interface PivotedMassProperties {
  readonly massKg: number;
  /** Centre of mass minus the modelled centre of mass (pivot 0 everywhere), body axes, m. */
  readonly centreShiftM: Vec3;
  /** Inertia about the shifted centre of mass, body axes, kg·m². */
  readonly inertia: Inertia3;
}

/**
 * Mass properties of a vehicle of mass `massKg` and inertia `inertia` (about its centre of mass, wings at pivot 0) with each wing turned to its
 * angle: the wing's pivot-0 contribution is removed and replaced by its turned one (parallel axis about the modelled centre), then the whole is
 * moved to its new centre of mass.
 */
export function pivotedMassProperties(
  massKg: number,
  inertia: Inertia3,
  wings: readonly { readonly hinge: HingeRuntime; readonly deg: number }[],
): PivotedMassProperties {
  let about: Matrix = inertia;
  let moment: Vec3 = [0, 0, 0];
  for (const { hinge, deg } of wings) {
    const from = wingCentre(hinge, 0);
    const to = wingCentre(hinge, deg);
    about = addM(about, addM(turnedInertia(hinge.axis, 0, hinge.inertia), offsetTerm(hinge.massKg, from)), -1);
    about = addM(about, addM(turnedInertia(hinge.axis, deg, hinge.inertia), offsetTerm(hinge.massKg, to)));
    moment = add3(moment, scale3(sub3(to, from), hinge.massKg));
  }
  const centreShiftM = scale3(moment, 1 / massKg);
  return { massKg, centreShiftM, inertia: addM(about, offsetTerm(massKg, centreShiftM), -1) };
}

/**
 * Torque about the modelled centre of mass of the wing mass displaced from pivot 0 (world axes, N·m): m R (c(δ) − c(0)) × (g − a), the
 * specific force of the vehicle (a = acceleration of its centre of mass): zero in free fall, the weight when supported.
 */
export function displacedWeightTorque(h: HingeRuntime, deg: number, orientation: Quaternion, gravity: Vec3, acceleration: Vec3): Vec3 {
  const shift = rotate(orientation, sub3(wingCentre(h, deg), wingCentre(h, 0)));
  return cross3(scale3(shift, h.massKg), sub3(gravity, acceleration));
}

/** Inertia of the wing about the pivot axis at angle `deg` (its own inertia about the axis plus m times the squared distance of its centre from it), kg·m². */
export function axialInertia(h: HingeRuntime, deg: number): number {
  const own = h.inertia[0] * h.axis[0] ** 2 + h.inertia[1] * h.axis[1] ** 2 + h.inertia[2] * h.axis[2] ** 2;
  const s = turn(h.axis, deg, h.centre);
  const away = sub3(s, scale3(h.axis, dot3(h.axis, s)));
  return own + h.massKg * dot3(away, away);
}

/** The vehicle inertia with every wing's pivot-0 contribution removed (about the modelled centre of mass) when it is positive definite, else null. */
export function inertiaWithoutWings(inertia: Inertia3, hinges: readonly HingeRuntime[]): Inertia3 | null {
  const rest = hinges.reduce<Matrix>(
    (sum, h) => addM(sum, addM(turnedInertia(h.axis, 0, h.inertia), offsetTerm(h.massKg, wingCentre(h, 0))), -1),
    inertia,
  );
  const [a, b, c] = rest;
  const minor2 = a[0] * b[1] - a[1] * b[0];
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  return a[0] > 0 && minor2 > 0 && det > 0 ? rest : null;
}

/** State of the vehicle body, the pivot and the aerodynamics one hinge reaction is computed from. World axes unless noted. */
export interface HingeInput {
  readonly orientation: Quaternion;
  readonly angularVelocity: Vec3;
  readonly angularAcceleration: Vec3;
  /** Acceleration of the vehicle's modelled centre of mass, m/s². */
  readonly linearAcceleration: Vec3;
  readonly deg: number;
  /** Pivot rate and acceleration, rad/s, rad/s². */
  readonly rateRadS: number;
  readonly accelRadS2: number;
  /** Aero force of the surface and its moment about the vehicle's centre of mass. */
  readonly aeroForce: Vec3;
  readonly aeroMoment: Vec3;
  /** Gravity vector, m/s². */
  readonly gravity: Vec3;
}

export interface HingeReaction {
  /** Force the vehicle exerts on the wing at the hinge, body axes, N. */
  readonly force: Vec3;
  /** Moment the vehicle exerts on the wing at the hinge, body axes, N·m. */
  readonly moment: Vec3;
  /** Component of the moment along the pivot axis: what the pivot servo has to hold, N·m (positive nose up). */
  readonly axialNm: number;
}

/**
 * Newton-Euler of the wing alone: m a_w = F_hinge + F_aero + m g and I α_w + ω_w × I ω_w = M_aero(about the wing centre) − s × F_hinge + M_hinge, with the wing
 * centre at hinge + s turning with the body and the pivot (ω_w = ω + δ̇ a, α_w = α + δ̈ a + δ̇ ω × a). Gravity, linear / angular acceleration and
 * gyroscopic terms are all inside; the hinge point has no moment arm of its own.
 */
export function hingeReaction(h: HingeRuntime, input: HingeInput): HingeReaction {
  const { orientation: q, angularVelocity: w, angularAcceleration: alpha } = input;
  const axis = rotate(q, h.axis);
  const hingeArm = rotate(q, h.hinge);
  const s = rotate(q, turn(h.axis, input.deg, h.centre));
  const wingRate = add3(w, scale3(axis, input.rateRadS));
  const wingAlpha = add3(add3(alpha, scale3(axis, input.accelRadS2)), scale3(cross3(w, axis), input.rateRadS));
  const acceleration = add3(
    add3(add3(input.linearAcceleration, cross3(alpha, hingeArm)), cross3(w, cross3(w, hingeArm))),
    add3(cross3(wingAlpha, s), cross3(wingRate, cross3(wingRate, s))),
  );
  const force = sub3(scale3(sub3(acceleration, input.gravity), h.massKg), input.aeroForce);
  const toPrincipal = (v: Vec3): Vec3 => turn(h.axis, -input.deg, rotateInverse(q, v));
  const fromPrincipal = (v: Vec3): Vec3 => rotate(q, turn(h.axis, input.deg, v));
  const inertiaTimes = (v: Vec3): Vec3 => {
    const p = toPrincipal(v);
    return fromPrincipal([h.inertia[0] * p[0], h.inertia[1] * p[1], h.inertia[2] * p[2]]);
  };
  const aeroAboutWing = sub3(input.aeroMoment, cross3(add3(hingeArm, s), input.aeroForce));
  const moment = add3(sub3(add3(inertiaTimes(wingAlpha), cross3(wingRate, inertiaTimes(wingRate))), aeroAboutWing), cross3(s, force));
  return { force: rotateInverse(q, force), moment: rotateInverse(q, moment), axialNm: dot3(moment, axis) };
}
