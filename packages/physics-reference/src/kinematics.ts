/**
 * Forward kinematics and recursive Newton-Euler in world axes. Every body frame sits at its centre of mass and is aligned with the world at
 * t = 0, so a joint given at t = 0 (anchor, axis) rides on its parent: axis = R_parent · axis0, and the child turns about it by the coordinate.
 */

import { elementAt } from '@lib/elementAt';
import { type M3, type V3, IDENTITY3, ZERO3, at, rotation, transpose3 } from './linalg';
import { add3, cross3, dot3, scale3, sub3 } from '@lib/vec3';
import { applyMat3, mulMat3 } from '@lib/axisRotation';
import { freeKinematics } from './freeBody';
import type { Tree } from './tree';

export interface BodyKin {
  /** Centre of mass. */
  readonly x: V3;
  readonly rotation: M3;
  readonly v: V3;
  readonly w: V3;
  /** Acceleration of the centre of mass. */
  readonly a: V3;
  readonly alpha: V3;
}

export const WORLD_KIN: BodyKin = { x: ZERO3, rotation: IDENTITY3, v: ZERO3, w: ZERO3, a: ZERO3, alpha: ZERO3 };

export interface Kin {
  readonly bodies: readonly BodyKin[];
  /** Per coordinate: a point of the axis (revolute) and the unit axis, world. */
  readonly points: readonly V3[];
  readonly axes: readonly V3[];
}

/** Kinematics of the tree at (q, qd, qdd). */
export function kinematics(tree: Tree, q: ArrayLike<number>, qd: ArrayLike<number>, qdd: ArrayLike<number>): Kin {
  const bodies: BodyKin[] = [];
  const points: V3[] = [];
  const axes: V3[] = [];
  for (const body of tree.bodies) {
    const parent = body.parent < 0 ? WORLD_KIN : elementAt(bodies, body.parent);
    const parentCom = body.parent < 0 ? ZERO3 : elementAt(tree.bodies, body.parent).com0;
    if (body.chart !== undefined) {
      const free = freeKinematics(body.chart, body.com0, body.coordinate, q, qd, qdd);
      free.axes.forEach((axis, k) => {
        axes[body.coordinate + k] = axis;
        points[body.coordinate + k] = free.x;
      });
      bodies.push({ x: free.x, rotation: free.rotation, v: free.v, w: free.w, a: free.a, alpha: free.alpha });
      continue;
    }
    const Rp = parent.rotation;
    if (body.kind === 'fixed') {
      const r = applyMat3(Rp, sub3(body.com0, parentCom));
      bodies.push({
        x: add3(parent.x, r),
        rotation: Rp,
        v: add3(parent.v, cross3(parent.w, r)),
        w: parent.w,
        a: add3(add3(parent.a, cross3(parent.alpha, r)), cross3(parent.w, cross3(parent.w, r))),
        alpha: parent.alpha,
      });
      continue;
    }
    const c = body.coordinate;
    const [pos, vel, acc] = [at(q, c), at(qd, c), at(qdd, c)];
    const axis = applyMat3(Rp, body.axis0);
    axes[c] = axis;
    if (body.kind === 'revolute') {
      const rP = applyMat3(Rp, sub3(body.anchor0, parentCom));
      const point = add3(parent.x, rP);
      points[c] = point;
      const turn = rotation(axis, pos);
      const s = applyMat3(turn, applyMat3(Rp, sub3(body.com0, body.anchor0)));
      const w = add3(parent.w, scale3(axis, vel));
      const alpha = add3(add3(parent.alpha, scale3(axis, acc)), cross3(parent.w, scale3(axis, vel)));
      const vP = add3(parent.v, cross3(parent.w, rP));
      const aP = add3(add3(parent.a, cross3(parent.alpha, rP)), cross3(parent.w, cross3(parent.w, rP)));
      bodies.push({
        x: add3(point, s),
        rotation: mulMat3(turn, Rp),
        v: add3(vP, cross3(w, s)),
        w,
        a: add3(add3(aP, cross3(alpha, s)), cross3(w, cross3(w, s))),
        alpha,
      });
    } else {
      const r = add3(applyMat3(Rp, sub3(body.com0, parentCom)), scale3(axis, pos));
      const slide = scale3(axis, vel);
      const x = add3(parent.x, r);
      points[c] = x;
      bodies.push({
        x,
        rotation: Rp,
        v: add3(add3(parent.v, cross3(parent.w, r)), slide),
        w: parent.w,
        a: add3(
          add3(add3(parent.a, cross3(parent.alpha, r)), cross3(parent.w, cross3(parent.w, r))),
          add3(scale3(cross3(parent.w, slide), 2), scale3(axis, acc)),
        ),
        alpha: parent.alpha,
      });
    }
  }
  return { bodies, points, axes };
}

/** Force / moment applied at each body's centre of mass, world axes (index = body). */
export interface BodyWrenches {
  readonly force: readonly V3[];
  readonly moment: readonly V3[];
}

/**
 * Generalised force the motion (kin) demands: τ = Σ Jᵀ (m (a − g) − f_ext ; I α + ω × I ω − m_ext). With qdd = 0 this is the bias (Coriolis,
 * gravity, minus the applied body wrenches); with a unit qdd, qd = 0, no gravity and no wrench it is a column of the mass matrix.
 */
export function generalizedForce(tree: Tree, kin: Kin, gravity: V3, wrenches: BodyWrenches | null): number[] {
  const tau = new Array<number>(tree.coordinates.length).fill(0);
  tree.bodies.forEach((body, index) => {
    if (body.chain.length === 0) return;
    const k = elementAt(kin.bodies, index);
    const inertia = mulMat3(mulMat3(k.rotation, body.inertia0), transpose3(k.rotation));
    let force = scale3(sub3(k.a, gravity), body.mass);
    let moment = add3(applyMat3(inertia, k.alpha), cross3(k.w, applyMat3(inertia, k.w)));
    if (wrenches !== null) {
      force = sub3(force, elementAt(wrenches.force, index));
      moment = sub3(moment, elementAt(wrenches.moment, index));
    }
    for (const c of body.chain) {
      const axis = elementAt(kin.axes, c);
      if (tree.coordinates[c]?.kind === 'prismatic') tau[c] = at(tau, c) + dot3(axis, force);
      else tau[c] = at(tau, c) + dot3(axis, add3(moment, cross3(sub3(k.x, elementAt(kin.points, c)), force)));
    }
  });
  return tau;
}
