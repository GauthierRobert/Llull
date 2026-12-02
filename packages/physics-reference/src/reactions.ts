/**
 * Constraint forces of the reference engine: the force each loop exerts on its body B and the wrench each tree joint transmits from its parent
 * to the body it carries (at the joint anchor, world axes). The joint wrench is the whole interaction of the parent with the subtree, as in
 * MuJoCo's `cfrc_int`: the sum over the subtree of m (a − g) minus the applied loads, springs and loop-constraint forces.
 */

import { elementAt } from '@lib/elementAt';
import { type Environment, type Evaluation, bilateralJacobian, bilateralRows, factorize } from './dynamics';
import { constraintCount, loopWrenches } from './constraints';
import { kinematics } from './kinematics';
import { type V3, ZERO3, projectOntoColumns, transpose3 } from './linalg';
import { add3, cross3, scale3, sub3 } from '@lib/vec3';
import { applyMat3, mulMat3 } from '@lib/axisRotation';

export interface Reactions {
  /** Per loop (model order): force on its body B. */
  readonly loops: V3[];
  /** Per tree coordinate: force and moment (about the anchor) the parent exerts on the body of the joint. */
  readonly joints: { readonly force: V3; readonly moment: V3 }[];
}

/** Multipliers of every row of the solve that produced `evaluation`. */
function multipliers(env: Environment, q: ArrayLike<number>, evaluation: Evaluation): number[] {
  if (evaluation.contact !== null) return evaluation.contact.lambda;
  return factorize(env, q).solve(evaluation.free, evaluation.target).lambda;
}

/** Reactions at the state (q, qd) that `evaluation` (its accelerations, loads and constraint solve) belongs to. */
export function reactionsOf(env: Environment, q: ArrayLike<number>, qd: ArrayLike<number>, evaluation: Evaluation): Reactions {
  const { tree, model } = env;
  const kin = kinematics(tree, q, qd, evaluation.qdd);
  const loopRows = constraintCount(env.loops);
  // minimum-norm over every bilateral row (a coupling can share a loop's coordinates), then the loop part
  const lambdaLoops =
    loopRows > 0
      ? projectOntoColumns(bilateralJacobian(env, q), multipliers(env, q, evaluation).slice(0, bilateralRows(env))).slice(0, loopRows)
      : [];
  const constraint = loopWrenches(tree, env.loops, kin, lambdaLoops);
  const demand = tree.bodies.map((body, index) => {
    const k = elementAt(kin.bodies, index);
    const inertia = mulMat3(mulMat3(k.rotation, body.inertia0), transpose3(k.rotation));
    const force = sub3(
      sub3(scale3(sub3(k.a, model.gravity), body.mass), elementAt(evaluation.wrenches.force, index)),
      elementAt(constraint.force, index),
    );
    const moment = sub3(
      sub3(add3(applyMat3(inertia, k.alpha), cross3(k.w, applyMat3(inertia, k.w))), elementAt(evaluation.wrenches.moment, index)),
      elementAt(constraint.moment, index),
    );
    return { force, moment };
  });
  const joints = tree.coordinates.map((c, coordinate) => {
    const carrier = elementAt(tree.bodies, c.body);
    const k = elementAt(kin.bodies, c.body);
    const anchor =
      c.kind === 'revolute' ? elementAt(kin.points, coordinate) : add3(k.x, applyMat3(k.rotation, sub3(carrier.anchor0, carrier.com0)));
    let force: V3 = ZERO3;
    let moment: V3 = ZERO3;
    tree.bodies.forEach((body, index) => {
      if (!body.chain.includes(coordinate)) return;
      const need = elementAt(demand, index);
      force = add3(force, need.force);
      moment = add3(moment, add3(need.moment, cross3(sub3(elementAt(kin.bodies, index).x, anchor), need.force)));
    });
    return { force, moment };
  });
  return { loops: constraint.onB, joints };
}
