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
}

/**
 * A transmission that loses power: a friction level on its input coordinate, scheduled from the force the coupling transmits. The force is read
 * from the multiplier of its rigid row (`row` >= 0, index in the couplings) or, with backlash, from the rows of its two edges (`stops`).
 */
export interface LossSource {
  readonly id: string;
  /** Input coordinate. */
  readonly coordinate: number;
  readonly ratio: number;
  readonly efficiency: { readonly forward: number; readonly backward: number };
  readonly row: number;
  readonly stops: readonly number[];
}

/**
 * One side of an end stop or of a backlash gap. Depth d = row · q − limit (positive = inside the stop; `row` = side · e_joint for a joint stop,
 * ± (ratio · e_a − e_b) with limit gap / 2 for the edges of a backlash); while d > 0 the row obeys d̈ = −stiffness · d − damping · ḋ
 * (the port's K / I_eff and B / I_eff: MuJoCo's direct solref) with a push-out force that cannot pull.
 */
export interface Stop {
  /** Result key: the joint of an end stop, the transmission of a backlash edge. */
  readonly joint: string;
  /** Dense row over the coordinates. */
  readonly row: readonly number[];
  readonly limit: number;
  /** 1/s². */
  readonly stiffness: number;
  /** 1/s. */
  readonly damping: number;
  /** Stiffness N·m/rad or N/m and damping of an end stop whose inertia is measured at every step (`inertiaMode: 'per_step'`); `stiffness` / `damping` hold the start-pose values. */
  readonly perStep?: { readonly stiffness: number; readonly damping: number; readonly inertia: number };
  /** Energy book (`energyBooks.ts`): the heat entry of the stop ('stop:<joint>' or 'backlash:<transmission>') and its spring stiffness in force units (N·m/rad or N/m). */
  readonly book?: { readonly entry: string; readonly stiffness: number };
}

export interface FrictionAxis {
  readonly joint: string;
  readonly coordinate: number;
  /** Constant dry friction of the joint, N·m or N: the level of the axis unless a run supplies per-step levels. */
  readonly base: number;
  /** Index in `jointPhysics.frictionJoints` whose per-step level is added to `base`, -1 for a constant axis. */
  readonly dynamicIndex: number;
  /** Indices in the environment's `losses` of the transmissions that lose power on this axis (the axis is their input coordinate). */
  readonly losses: readonly number[];
}

function coordinateOf(tree: Tree, joint: string, owner: string): number {
  const found = tree.coordinates.findIndex((candidate) => candidate.jointId === joint);
  if (found < 0) throw new ReferenceRefusal(`${owner} names joint '${joint}', which is not a moving joint of the model`);
  return found;
}

/** A backlash edge engages within 1e-6 (SI) of its bound (contacts.ts): the two edges must be further apart than their bands. */
const BACKLASH_MIN_HALF_GAP = 1e-6;

function checkedTransmission(coupling: SimulationModel['transmissions'][number], tree: Tree): { a: number; b: number } {
  const [a, b] = [
    coordinateOf(tree, coupling.a, `transmission '${coupling.id}'`),
    coordinateOf(tree, coupling.b, `transmission '${coupling.id}'`),
  ];
  if (a === b) throw new ReferenceRefusal(`transmission '${coupling.id}' couples joint '${coupling.a}' to itself`);
  if (!Number.isFinite(coupling.ratio)) throw new ReferenceRefusal(`transmission '${coupling.id}' has a non-finite ratio`);
  const efficiency = coupling.efficiency;
  if (efficiency !== undefined && !(efficiency.forward > 0 && Number.isFinite(efficiency.forward) && Number.isFinite(efficiency.backward)))
    throw new ReferenceRefusal(`transmission '${coupling.id}' needs a positive forward efficiency and a finite backward efficiency`);
  const gap = coupling.backlash;
  if (
    (gap !== undefined &&
      !(
        Number.isFinite(gap.gap) &&
        Number.isFinite(gap.stiffness) &&
        Number.isFinite(gap.damping) &&
        Number.isFinite(gap.effectiveInertia)
      )) ||
    (gap !== undefined && !(gap.gap >= 2 * BACKLASH_MIN_HALF_GAP && gap.stiffness >= 0 && gap.damping >= 0 && gap.effectiveInertia > 0))
  )
    throw new ReferenceRefusal(
      `backlash of '${coupling.id}' needs a finite gap of at least ${2 * BACKLASH_MIN_HALF_GAP} (the stop band), stiffness and damping >= 0 and a positive effective inertia`,
    );
  return { a, b };
}

/** The rigid rows q_b = ratio · q_a: the transmissions without backlash (a backlashed one acts through its edge rows, see `compileStops`). */
export function compileCouplings(model: SimulationModel, tree: Tree): Coupling[] {
  return model.transmissions.flatMap((coupling) => {
    const { a, b } = checkedTransmission(coupling, tree);
    return coupling.backlash === undefined ? [{ id: coupling.id, a, b, ratio: coupling.ratio }] : [];
  });
}

export function compileStops(model: SimulationModel, tree: Tree): Stop[] {
  const n = tree.coordinates.length;
  const dense = (terms: readonly (readonly [number, number])[]): number[] => {
    const row = new Array<number>(n).fill(0);
    for (const [coordinate, coefficient] of terms) row[coordinate] = (row[coordinate] ?? 0) + coefficient;
    return row;
  };
  const joints = (model.jointPhysics?.limits ?? []).flatMap((limit) => {
    const coordinate = coordinateOf(tree, limit.joint, 'an end stop');
    const inertia = limit.effectiveInertia;
    if (!(inertia > 0) || !Number.isFinite(inertia))
      throw new ReferenceRefusal(`end stop of '${limit.joint}' has no positive effective inertia`);
    if (!(limit.stiffness >= 0) || !(limit.damping >= 0))
      throw new ReferenceRefusal(`end stop of '${limit.joint}' has a negative stiffness or damping`);
    if (limit.min > limit.max) throw new ReferenceRefusal(`end stop of '${limit.joint}' has min above max`);
    const stiffness = limit.stiffness / inertia;
    const damping = limit.damping / inertia;
    const perStep = limit.inertiaMode === 'per_step' ? { perStep: { stiffness: limit.stiffness, damping: limit.damping, inertia } } : {};
    const book = { book: { entry: `stop:${limit.joint}`, stiffness: limit.stiffness } };
    return [
      ...(Number.isFinite(limit.max)
        ? [{ joint: limit.joint, row: dense([[coordinate, 1]]), limit: limit.max, stiffness, damping, ...perStep, ...book }]
        : []),
      ...(Number.isFinite(limit.min)
        ? [{ joint: limit.joint, row: dense([[coordinate, -1]]), limit: -limit.min, stiffness, damping, ...perStep, ...book }]
        : []),
    ];
  });
  const backlashed = model.transmissions.flatMap((coupling) => {
    const gap = coupling.backlash;
    if (gap === undefined) return [];
    const { a, b } = checkedTransmission(coupling, tree);
    // tendon length L = ratio · q_a − q_b within ±gap/2 (driven units); each edge is a stop on ±L
    const edge = (side: 1 | -1): Stop => ({
      joint: coupling.id,
      row: dense([
        [a, side * coupling.ratio],
        [b, -side],
      ]),
      limit: gap.gap / 2,
      stiffness: gap.stiffness / gap.effectiveInertia,
      damping: gap.damping / gap.effectiveInertia,
      ...(gap.inertiaMode === 'per_step'
        ? { perStep: { stiffness: gap.stiffness, damping: gap.damping, inertia: gap.effectiveInertia } }
        : {}),
      book: { entry: `backlash:${coupling.id}`, stiffness: gap.stiffness },
    });
    return [edge(1), edge(-1)];
  });
  return [...joints, ...backlashed];
}

/** The transmissions with an efficiency, with where their transmitted force is read. */
export function compileLosses(model: SimulationModel, tree: Tree, couplings: readonly Coupling[], stops: readonly Stop[]): LossSource[] {
  return model.transmissions.flatMap((coupling) => {
    if (coupling.efficiency === undefined) return [];
    const { a } = checkedTransmission(coupling, tree);
    return [
      {
        id: coupling.id,
        coordinate: a,
        ratio: coupling.ratio,
        efficiency: coupling.efficiency,
        row: couplings.findIndex((rigid) => rigid.id === coupling.id),
        stops: stops.flatMap((stop, i) => (coupling.backlash !== undefined && stop.joint === coupling.id ? [i] : [])),
      },
    ];
  });
}

/** An axis per joint with constant dry friction or a state-dependent friction level (`jointPhysics.frictionJoints`). */
export function compileFrictions(model: SimulationModel, tree: Tree, losses: readonly LossSource[]): FrictionAxis[] {
  const dynamic = model.jointPhysics?.frictionJoints ?? [];
  dynamic.forEach((joint) => coordinateOf(tree, joint, 'a friction level'));
  return tree.coordinates.flatMap((c, coordinate) => {
    const dynamicIndex = dynamic.indexOf(c.jointId);
    const lossy = losses.flatMap((loss, k) => (loss.coordinate === coordinate ? [k] : []));
    return c.friction > 0 || dynamicIndex >= 0 || lossy.length > 0
      ? [{ joint: c.jointId, coordinate, base: c.friction, dynamicIndex, losses: lossy }]
      : [];
  });
}
