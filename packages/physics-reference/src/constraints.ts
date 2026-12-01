/** Loop closures as hard position constraints: residual, velocity Jacobian and the velocity-product (bias) term, from the same kinematics pass. */

import { elementAt } from '@lib/elementAt';
import type { SimulationModel } from '@core/dynamics/physicsEngine';
import { WORLD_KIN, kinematics, type BodyKin, type Kin } from './kinematics';
import { type V3, ZERO3, add3, at, cross3, dot3, matVec, sub3 } from './linalg';
import { ReferenceRefusal, type Tree } from './tree';

export interface Loop {
  readonly id: string;
  readonly kind: 'revolute' | 'spherical';
  /** Body indices, -1 = the world. */
  readonly a: number;
  readonly b: number;
  readonly anchor: V3;
  /** Axis (fixed in A) and two unit vectors perpendicular to it (fixed in B), world at t = 0. */
  readonly axis: V3;
  readonly perpendicular: readonly [V3, V3];
}

function perpendicularPair(axis: V3): [V3, V3] {
  const helper: V3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const first = cross3(axis, helper);
  const length = Math.hypot(first[0], first[1], first[2]);
  const e1: V3 = [first[0] / length, first[1] / length, first[2] / length];
  return [e1, cross3(axis, e1)];
}

export function compileLoops(model: SimulationModel, tree: Tree): Loop[] {
  const index = (id: string, loop: string): number => {
    if (id === 'world') return -1;
    const found = tree.indexOf.get(id);
    if (found === undefined) throw new ReferenceRefusal(`loop '${loop}' joins unknown body '${id}'`);
    const chain = elementAt(tree.bodies, found).chain;
    if (chain.some((c) => elementAt(tree.coordinates, c).virtual))
      throw new ReferenceRefusal(`loop '${loop}' joins '${id}', which belongs to a free body (not modelled)`);
    return found;
  };
  return model.loops.map((loop) => {
    const length = Math.hypot(loop.axis[0], loop.axis[1], loop.axis[2]);
    const axis: V3 = length > 0 ? [loop.axis[0] / length, loop.axis[1] / length, loop.axis[2] / length] : [0, 0, 1];
    return {
      id: loop.id,
      kind: loop.kind,
      a: index(loop.bodyA, loop.id),
      b: index(loop.bodyB, loop.id),
      anchor: loop.anchor,
      axis,
      perpendicular: perpendicularPair(axis),
    };
  });
}

/** Number of scalar equations of a loop. */
const loopRows = (loop: Loop): number => (loop.kind === 'revolute' ? 5 : 3);

export const constraintCount = (loops: readonly Loop[]): number => loops.reduce((sum, loop) => sum + loopRows(loop), 0);

interface Pinned {
  readonly body: BodyKin;
  readonly arm: V3;
}

function pinned(tree: Tree, kin: Kin, index: number, anchor: V3): Pinned {
  const body = index < 0 ? WORLD_KIN : elementAt(kin.bodies, index);
  const com = index < 0 ? ZERO3 : elementAt(tree.bodies, index).com0;
  return { body, arm: matVec(body.rotation, sub3(anchor, com)) };
}

const pointVelocity = (p: Pinned): V3 => add3(p.body.v, cross3(p.body.w, p.arm));
const pointAcceleration = (p: Pinned): V3 => add3(add3(p.body.a, cross3(p.body.alpha, p.arm)), cross3(p.body.w, cross3(p.body.w, p.arm)));

export interface LoopRows {
  /** Position residual, its rate and its second derivative at the state of the pass (velocity terms only when the pass had qdd = 0). */
  readonly c: number[];
  readonly cd: number[];
  readonly cdd: number[];
}

/** Residual and derivatives of every loop at the pass `kin`. */
export function evaluateLoops(tree: Tree, loops: readonly Loop[], kin: Kin): LoopRows {
  const rows: LoopRows = { c: [], cd: [], cdd: [] };
  for (const loop of loops) {
    const pa = pinned(tree, kin, loop.a, loop.anchor);
    const pb = pinned(tree, kin, loop.b, loop.anchor);
    const position = sub3(add3(pa.body.x, pa.arm), add3(pb.body.x, pb.arm));
    const velocity = sub3(pointVelocity(pa), pointVelocity(pb));
    const acceleration = sub3(pointAcceleration(pa), pointAcceleration(pb));
    for (let k = 0; k < 3; k++) {
      rows.c.push(at(position, k));
      rows.cd.push(at(velocity, k));
      rows.cdd.push(at(acceleration, k));
    }
    if (loop.kind !== 'revolute') continue;
    const u = matVec(pa.body.rotation, loop.axis);
    const relativeW = sub3(pa.body.w, pb.body.w);
    const relativeAlpha = sub3(pa.body.alpha, pb.body.alpha);
    for (const direction of loop.perpendicular) {
      const e = matVec(pb.body.rotation, direction);
      const normal = cross3(u, e);
      rows.c.push(dot3(u, e));
      rows.cd.push(dot3(relativeW, normal));
      const turning = add3(cross3(cross3(pa.body.w, u), e), cross3(u, cross3(pb.body.w, e)));
      rows.cdd.push(dot3(relativeAlpha, normal) + dot3(relativeW, turning));
    }
  }
  return rows;
}

/** Jacobian G (rows = equations, columns = coordinates) at `q`: the constraint rates for unit coordinate velocities. */
export function loopJacobian(tree: Tree, loops: readonly Loop[], q: ArrayLike<number>): number[][] {
  const n = tree.coordinates.length;
  const zero = new Array<number>(n).fill(0);
  const rows = constraintCount(loops);
  const g: number[][] = Array.from({ length: rows }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const unit = zero.slice();
    unit[j] = 1;
    const { cd } = evaluateLoops(tree, loops, kinematics(tree, q, unit, zero));
    cd.forEach((value, row) => {
      elementAt(g, row)[j] = value;
    });
  }
  return g;
}

/** Wrench (force, moment about the centre of mass; world axes) the constraints exert on every body, and the force each loop exerts on its body B. */
interface ConstraintWrenches {
  readonly force: V3[];
  readonly moment: V3[];
  readonly onB: V3[];
}

/**
 * Forces the multipliers `lambda` of the loop rows put on the bodies: wrench on a body = −λᵀ ∂c/∂(body velocity). A pin row (c = p_A − p_B) pushes
 * +λ on B and −λ on A at the pin; an axis-alignment row turns B by +λ · (u × e) and A by the opposite.
 */
export function loopWrenches(tree: Tree, loops: readonly Loop[], kin: Kin, lambda: readonly number[]): ConstraintWrenches {
  const result: ConstraintWrenches = { force: tree.bodies.map(() => ZERO3), moment: tree.bodies.map(() => ZERO3), onB: [] };
  const push = (index: number, force: V3, moment: V3): void => {
    if (index < 0) return;
    result.force[index] = add3(elementAt(result.force, index), force);
    result.moment[index] = add3(elementAt(result.moment, index), moment);
  };
  let row = 0;
  for (const loop of loops) {
    const pa = pinned(tree, kin, loop.a, loop.anchor);
    const pb = pinned(tree, kin, loop.b, loop.anchor);
    const force: V3 = [at(lambda, row), at(lambda, row + 1), at(lambda, row + 2)];
    let turn: V3 = ZERO3;
    if (loop.kind === 'revolute') {
      const u = matVec(pa.body.rotation, loop.axis);
      loop.perpendicular.forEach((direction, k) => {
        const normal = cross3(u, matVec(pb.body.rotation, direction));
        turn = add3(turn, scaled(normal, at(lambda, row + 3 + k)));
      });
    }
    push(loop.b, force, add3(cross3(pb.arm, force), turn));
    push(loop.a, scaled(force, -1), add3(cross3(pa.arm, scaled(force, -1)), scaled(turn, -1)));
    result.onB.push(force);
    row += loopRows(loop);
  }
  return result;
}

const scaled = (v: V3, s: number): V3 => [v[0] * s, v[1] * s, v[2] * s];
