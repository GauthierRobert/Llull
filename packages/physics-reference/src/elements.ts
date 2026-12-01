/**
 * Joint-space constraint elements of the model: rigid transmission couplings (bilateral rows q_b = ratio · q_a), end stops (unilateral rows with
 * the acceleration law of MuJoCo's direct soft limit) and dry friction axes (stick / slip).
 */

import type { SimulationModel } from '@core/dynamics/physicsEngine';
import { ReferenceRefusal, type Tree } from './tree';

export interface Coupling {
  readonly id: string;
  /** Coordinates of the input and the driven joint. */
  readonly a: number;
  readonly b: number;
  /** q_b per q_a. */
  readonly ratio: number;
  /** Efficiencies of the coupling (absent = lossless): its loss is a friction level on the input coordinate `a`, scheduled from the transmitted force. */
  readonly efficiency?: { readonly forward: number; readonly backward: number };
}

/**
 * One side of an end stop. Depth d = side · (q − bound) (positive = inside the stop); while d > 0 the row obeys d̈ = −stiffness · d − damping · ḋ
 * (the port's K / I_eff and B / I_eff: MuJoCo's direct solref) with a push-out force that cannot pull.
 */
export interface Stop {
  readonly joint: string;
  readonly coordinate: number;
  readonly side: 1 | -1;
  readonly bound: number;
  /** 1/s². */
  readonly stiffness: number;
  /** 1/s. */
  readonly damping: number;
}

export interface FrictionAxis {
  readonly joint: string;
  readonly coordinate: number;
  /** Constant dry friction of the joint, N·m or N: the level of the axis unless a run supplies per-step levels. */
  readonly base: number;
  /** Index in `jointPhysics.frictionJoints` whose per-step level is added to `base`, -1 for a constant axis. */
  readonly dynamicIndex: number;
  /** Indices in the environment's couplings that lose power on this axis (the axis is their input coordinate). */
  readonly losses: readonly number[];
}

function coordinateOf(tree: Tree, joint: string, owner: string): number {
  const found = tree.coordinates.findIndex((candidate) => candidate.jointId === joint);
  if (found < 0) throw new ReferenceRefusal(`${owner} names joint '${joint}', which is not a moving joint of the model`);
  return found;
}

export function compileCouplings(model: SimulationModel, tree: Tree): Coupling[] {
  return model.transmissions.map((coupling) => {
    const [a, b] = [
      coordinateOf(tree, coupling.a, `transmission '${coupling.id}'`),
      coordinateOf(tree, coupling.b, `transmission '${coupling.id}'`),
    ];
    if (a === b) throw new ReferenceRefusal(`transmission '${coupling.id}' couples joint '${coupling.a}' to itself`);
    if (!Number.isFinite(coupling.ratio)) throw new ReferenceRefusal(`transmission '${coupling.id}' has a non-finite ratio`);
    const efficiency = coupling.efficiency;
    if (
      efficiency !== undefined &&
      !(efficiency.forward > 0 && Number.isFinite(efficiency.forward) && Number.isFinite(efficiency.backward))
    )
      throw new ReferenceRefusal(`transmission '${coupling.id}' needs a positive forward efficiency and a finite backward efficiency`);
    return { id: coupling.id, a, b, ratio: coupling.ratio, ...(efficiency === undefined ? {} : { efficiency }) };
  });
}

export function compileStops(model: SimulationModel, tree: Tree): Stop[] {
  return (model.jointPhysics?.limits ?? []).flatMap((limit) => {
    const coordinate = coordinateOf(tree, limit.joint, 'an end stop');
    const inertia = limit.effectiveInertia;
    if (!(inertia > 0) || !Number.isFinite(inertia))
      throw new ReferenceRefusal(`end stop of '${limit.joint}' has no positive effective inertia`);
    if (!(limit.stiffness >= 0) || !(limit.damping >= 0))
      throw new ReferenceRefusal(`end stop of '${limit.joint}' has a negative stiffness or damping`);
    if (limit.min > limit.max) throw new ReferenceRefusal(`end stop of '${limit.joint}' has min above max`);
    const stiffness = limit.stiffness / inertia;
    const damping = limit.damping / inertia;
    return [
      ...(Number.isFinite(limit.max) ? [{ joint: limit.joint, coordinate, side: 1 as const, bound: limit.max, stiffness, damping }] : []),
      ...(Number.isFinite(limit.min) ? [{ joint: limit.joint, coordinate, side: -1 as const, bound: limit.min, stiffness, damping }] : []),
    ];
  });
}

/** An axis per joint with constant dry friction or a state-dependent friction level (`jointPhysics.frictionJoints`). */
export function compileFrictions(model: SimulationModel, tree: Tree, couplings: readonly Coupling[]): FrictionAxis[] {
  const dynamic = model.jointPhysics?.frictionJoints ?? [];
  dynamic.forEach((joint) => coordinateOf(tree, joint, 'a friction level'));
  return tree.coordinates.flatMap((c, coordinate) => {
    const dynamicIndex = dynamic.indexOf(c.jointId);
    const losses = couplings.flatMap((coupling, k) => (coupling.a === coordinate && coupling.efficiency !== undefined ? [k] : []));
    return c.friction > 0 || dynamicIndex >= 0 || losses.length > 0
      ? [{ joint: c.jointId, coordinate, base: c.friction, dynamicIndex, losses }]
      : [];
  });
}
