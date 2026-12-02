/** Forward dynamics of the tree with hard loop constraints: M(q) q̈ + b = Q − Gᵀλ, G q̈ = −Ġ q̇, and the projections that keep the loops closed. */

import { elementAt } from '@lib/elementAt';
import type { BodyKinematics, SimulationModel, SimulationState } from '@core/dynamics/physicsEngine';
import { type Loop, constraintCount, evaluateLoops, loopJacobian } from './constraints';
import { type ContactSolution, solveContacts } from './contacts';
import {
  type Coupling,
  type FrictionAxis,
  type LossSource,
  type Stop,
  compileCouplings,
  compileFrictions,
  compileLosses,
  compileStops,
} from './elements';
import { type BodyWrenches, generalizedForce, kinematics, type Kin, WORLD_KIN } from './kinematics';
import { type V3, ZERO3, at, choleskySolve, quaternionOf, semiDefiniteSolver } from './linalg';
import { add3, cross3, dot3, scale3, sub3 } from '@lib/vec3';
import { applyMat3 } from '@lib/axisRotation';
import { cholesky } from '@lib/denseLinalg';
import { ReferenceRefusal, type Tree } from './tree';

/** Forces held constant over one physics step (the actuator block) and the servo set-points of the instant. */
export interface Controls {
  /** Per coordinate, N·m or N. */
  readonly jointForce: readonly number[];
  readonly bodyForce: ReadonlyMap<number, V3>;
  readonly bodyMoment: ReadonlyMap<number, V3>;
  /** Per servo: the set-point at this instant and the gains in force. */
  readonly servos: readonly { readonly setpoint: number; readonly stiffness: number; readonly damping: number }[];
  /** Per friction axis of the environment: the level in force, N·m or N (the run's per-step levels; absent = each axis's constant friction). */
  readonly frictionLevels?: ArrayLike<number>;
  /** The end stops with the per-step inertia of the step applied (same order as `env.stops`; absent = `env.stops`). */
  readonly stops?: readonly Stop[];
}

export interface Environment {
  readonly model: SimulationModel;
  readonly tree: Tree;
  readonly loops: readonly Loop[];
  /** Rigid transmission rows q_b = ratio · q_a. */
  readonly couplings: readonly Coupling[];
  readonly stops: readonly Stop[];
  /** Lossy transmissions (friction levels on their input coordinates). */
  readonly losses: readonly LossSource[];
  readonly frictions: readonly FrictionAxis[];
  /** Coordinate of each servo, in `model.servos` order. */
  readonly servoCoordinates: readonly number[];
  readonly springs: readonly { readonly spring: NonNullable<SimulationModel['springs']>[number]; readonly a: number; readonly b: number }[];
  readonly bodyStateIndices: readonly number[];
}

const zeros = (n: number): number[] => new Array<number>(n).fill(0);

export function createEnvironment(model: SimulationModel, tree: Tree, loops: readonly Loop[]): Environment {
  const bodyIndex = (id: string): number => {
    if (id === 'world') return -1;
    const found = tree.indexOf.get(id);
    if (found === undefined) throw new ReferenceRefusal(`unknown body '${id}'`);
    return found;
  };
  const coordinateOf = (joint: string): number => {
    const found = tree.coordinates.findIndex((candidate) => candidate.jointId === joint);
    if (found < 0) throw new ReferenceRefusal(`unknown joint '${joint}'`);
    return found;
  };
  const couplings = compileCouplings(model, tree);
  const stops = compileStops(model, tree);
  const losses = compileLosses(model, tree, couplings, stops);
  return {
    model,
    tree,
    loops,
    couplings,
    stops,
    losses,
    frictions: compileFrictions(model, tree, losses),
    servoCoordinates: model.servos.map((servo) => coordinateOf(servo.joint)),
    springs: (model.springs ?? []).map((spring) => ({ spring, a: bodyIndex(spring.bodyA), b: bodyIndex(spring.bodyB) })),
    bodyStateIndices: (model.bodyStates ?? []).map(bodyIndex),
  };
}

/** The load callback's view of a kinematics pass. */
export function stateOf(env: Environment, time: number, q: ArrayLike<number>, qd: ArrayLike<number>, kin: Kin): SimulationState {
  const { tree } = env;
  const bodies: Record<string, BodyKinematics> = {};
  for (const index of env.bodyStateIndices) {
    const k = elementAt(kin.bodies, index);
    bodies[elementAt(tree.bodies, index).id] = {
      position: k.x,
      orientation: quaternionOf(k.rotation),
      linearVelocity: k.v,
      angularVelocity: k.w,
    };
  }
  return {
    time,
    jointPosition: Object.fromEntries(tree.coordinates.flatMap((c, i) => (c.virtual ? [] : [[c.jointId, at(q, i)]]))),
    jointVelocity: Object.fromEntries(tree.coordinates.flatMap((c, i) => (c.virtual ? [] : [[c.jointId, at(qd, i)]]))),
    ...(env.bodyStateIndices.length > 0 ? { bodies } : {}),
  };
}

function addWrench(table: Map<number, V3>, index: number, value: V3): void {
  if (index >= 0) table.set(index, add3(table.get(index) ?? ZERO3, value));
}

export interface SpringState {
  readonly id: string;
  readonly stiffness: number;
  readonly freeLength: number;
  readonly a: number;
  readonly b: number;
  readonly armA: V3;
  readonly armB: V3;
  readonly length: number;
  /** m/s. */
  readonly rate: number;
  /** Force on A along the line to B, N (positive = pulling together). */
  readonly force: V3;
  /** Signed magnitude, N. */
  readonly magnitude: number;
}

/** Length, rate and force of every point spring at a kinematics pass (springs of zero length carry no force). */
export function springStates(env: Environment, kin: Kin): SpringState[] {
  const { tree } = env;
  const states: SpringState[] = [];
  for (const { spring, a, b } of env.springs) {
    const ends = [
      { index: a, point: spring.pointA },
      { index: b, point: spring.pointB },
    ].map(({ index, point }) => {
      const body = index < 0 ? WORLD_KIN : elementAt(kin.bodies, index);
      const arm = applyMat3(body.rotation, sub3(point, index < 0 ? ZERO3 : elementAt(tree.bodies, index).com0));
      return { arm, position: add3(body.x, arm), velocity: add3(body.v, cross3(body.w, arm)) };
    });
    const ea = elementAt(ends, 0);
    const eb = elementAt(ends, 1);
    const span = sub3(eb.position, ea.position);
    const length = Math.hypot(span[0], span[1], span[2]);
    const direction: V3 = length > 0 ? scale3(span, 1 / length) : ZERO3;
    const rate = dot3(sub3(eb.velocity, ea.velocity), direction);
    const magnitude = length > 0 ? spring.stiffness * (length - spring.freeLength) + spring.damping * rate : 0;
    states.push({
      id: spring.id,
      stiffness: spring.stiffness,
      freeLength: spring.freeLength,
      a,
      b,
      armA: ea.arm,
      armB: eb.arm,
      length,
      rate,
      force: scale3(direction, magnitude),
      magnitude,
    });
  }
  return states;
}

function springWrenches(env: Environment, kin: Kin, force: Map<number, V3>, moment: Map<number, V3>): void {
  for (const state of springStates(env, kin)) {
    addWrench(force, state.a, state.force);
    addWrench(moment, state.a, cross3(state.armA, state.force));
    addWrench(force, state.b, scale3(state.force, -1));
    addWrench(moment, state.b, cross3(state.armB, scale3(state.force, -1)));
  }
}

const gravityOf = (env: Environment): V3 => env.model.gravity;

/** Force each servo applies at the instant: clamp(kp (setpoint − q) − kd v, ±maxForce). */
export function servoForces(env: Environment, q: ArrayLike<number>, qd: ArrayLike<number>, controls: Controls): number[] {
  return env.model.servos.map((servo, i) => {
    const gain = elementAt(controls.servos, i);
    const coordinate = elementAt(env.servoCoordinates, i);
    const raw = gain.stiffness * (gain.setpoint - at(q, coordinate)) - gain.damping * at(qd, coordinate);
    return Math.max(-servo.maxForce, Math.min(servo.maxForce, raw));
  });
}

/** Mass matrix at q: n unit-acceleration passes (qd = 0, no gravity), armature on the diagonal. */
function massMatrix(env: Environment, q: ArrayLike<number>): number[][] {
  const { tree } = env;
  const n = tree.coordinates.length;
  const m: number[][] = Array.from({ length: n }, () => zeros(n));
  const rest = zeros(n);
  for (let j = 0; j < n; j++) {
    const unit = zeros(n);
    unit[j] = 1;
    const column = generalizedColumn(env, q, rest, unit);
    column.forEach((value, i) => {
      elementAt(m, i)[j] = value;
    });
  }
  for (let i = 0; i < n; i++) elementAt(m, i)[i] = at(elementAt(m, i), i) + elementAt(tree.coordinates, i).armature;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < i; j++) elementAt(m, i)[j] = elementAt(m, j)[i] = 0.5 * (at(elementAt(m, i), j) + at(elementAt(m, j), i));
  return m;
}

const generalizedColumn = (env: Environment, q: ArrayLike<number>, qd: ArrayLike<number>, qdd: number[]): number[] =>
  generalizedForce(env.tree, kinematics(env.tree, q, qd, qdd), ZERO3, null);

/** Mass matrix factor and constraint operators (loops, couplings, extra rows) at one configuration. */
export interface Factor {
  /** Constrained inverse mass: M⁻¹ v − W S⁺ G M⁻¹ v. */
  inverse(v: readonly number[]): number[];
  /** M⁻¹ Gᵀ S⁺ r: the coordinate change that removes the constraint-space vector `r` (rows = equations). */
  correction(r: readonly number[]): number[];
  /** G v (equation space). */
  jacobianTimes(v: readonly number[]): number[];
  /**
   * Accelerations M⁻¹ (v − Gᵀ λ) that satisfy G q̈ = target, the multipliers λ (rows = equations), the rows the solve dropped as dependent
   * (their equation is only satisfied when consistent) and the unconstrained accelerations M⁻¹ v.
   */
  solve(v: readonly number[], target: readonly number[]): { qdd: number[]; lambda: number[]; dropped: readonly number[]; free: number[] };
}

/** Rows of the bilateral constraints: every loop equation, then every transmission coupling. */
export const bilateralRows = (env: Environment): number => constraintCount(env.loops) + env.couplings.length;

/** Jacobian of every bilateral row at q: the loop equations, then the couplings. */
export const bilateralJacobian = (env: Environment, q: ArrayLike<number>): number[][] => [
  ...(env.loops.length > 0 ? loopJacobian(env.tree, env.loops, q) : []),
  ...couplingRows(env),
];

const couplingRows = (env: Environment): number[][] =>
  env.couplings.map((coupling) => {
    const row = zeros(env.tree.coordinates.length);
    row[coupling.b] = 1;
    row[coupling.a] = at(row, coupling.a) - coupling.ratio;
    return row;
  });

/** Constraint operators of the configuration `q`; the mass matrix and the loop Jacobian are computed once, then any extra rows are added. */
function factorization(env: Environment, q: ArrayLike<number>): (extra?: readonly (readonly number[])[]) => Factor {
  const mass = massMatrix(env, q);
  const l = cholesky(mass, 0);
  if (l === null) throw new ReferenceRefusal('the mass matrix is not positive definite (a moving body without mass or inertia)');
  const n = mass.length;
  const base = bilateralJacobian(env, q);
  return (extra = []) => {
    const g = [...base, ...extra];
    if (g.length === 0) {
      return {
        inverse: (v) => choleskySolve(l, v),
        correction: () => zeros(n),
        jacobianTimes: () => [],
        solve: (v) => ({ qdd: choleskySolve(l, v), lambda: [], dropped: [], free: choleskySolve(l, v) }),
      };
    }
    const w = g.map((row) => choleskySolve(l, row));
    const schur = g.map((row) => w.map((column) => row.reduce((sum, value, k) => sum + value * at(column, k), 0)));
    const solver = semiDefiniteSolver(schur);
    const jacobianTimes = (v: readonly number[]): number[] => g.map((row) => row.reduce((sum, value, k) => sum + value * at(v, k), 0));
    const correction = (r: readonly number[]): number[] => {
      const lambda = solver(r);
      return zeros(n).map((_, k) => w.reduce((sum, column, row) => sum + at(column, k) * at(lambda, row), 0));
    };
    return {
      inverse: (v) => {
        const free = choleskySolve(l, v);
        const fix = correction(jacobianTimes(free));
        return free.map((value, k) => value - at(fix, k));
      },
      correction,
      jacobianTimes,
      solve: (v, target) => {
        const free = choleskySolve(l, v);
        const lambda = solver(jacobianTimes(free).map((value, row) => value - at(target, row)));
        return {
          qdd: free.map((value, k) => value - w.reduce((sum, column, row) => sum + at(column, k) * at(lambda, row), 0)),
          lambda,
          dropped: solver.dropped,
          free,
        };
      },
    };
  };
}

export const factorize = (env: Environment, q: ArrayLike<number>, extra: readonly (readonly number[])[] = []): Factor =>
  factorization(env, q)(extra);

export interface Evaluation {
  readonly qdd: number[];
  readonly kin: Kin;
  /** Applied body wrenches (loads, actuators, springs), the generalised force without constraints and the bilateral acceleration targets. */
  readonly wrenches: BodyWrenches;
  readonly free: number[];
  readonly target: number[];
  /** Per coordinate, the force of the loads, held actuators and servos (before damping and joint springs), N·m or N: what the engine's applied work is made of. */
  readonly drive: number[];
  /** Contact modes and forces; null when the model has no end stops or friction. */
  readonly contact: ContactSolution | null;
}

/** Accelerations of the state at time `t` under `controls` (the loads are called here, at this state). */
export function accelerations(env: Environment, t: number, q: ArrayLike<number>, qd: ArrayLike<number>, controls: Controls): Evaluation {
  const { tree, model } = env;
  const n = tree.coordinates.length;
  const kin = kinematics(tree, q, qd, zeros(n));
  const loads = model.loads(stateOf(env, t, q, qd, kin));
  const force = new Map<number, V3>(controls.bodyForce);
  const moment = new Map<number, V3>(controls.bodyMoment);
  for (const [id, value] of Object.entries(loads.bodyForces)) addWrench(force, tree.indexOf.get(id) ?? -1, value);
  for (const [id, value] of Object.entries(loads.bodyMoments ?? {})) addWrench(moment, tree.indexOf.get(id) ?? -1, value);
  springWrenches(env, kin, force, moment);
  const wrenches: BodyWrenches = {
    force: tree.bodies.map((_, i) => force.get(i) ?? ZERO3),
    moment: tree.bodies.map((_, i) => moment.get(i) ?? ZERO3),
  };
  const bias = generalizedForce(tree, kin, gravityOf(env), wrenches);
  const servoLoad = zeros(n);
  servoForces(env, q, qd, controls).forEach((value, s) => {
    const coordinate = elementAt(env.servoCoordinates, s);
    servoLoad[coordinate] = at(servoLoad, coordinate) + value;
  });
  const drive = tree.coordinates.map((c, i) => (loads.jointForces[c.jointId] ?? 0) + at(controls.jointForce, i) + at(servoLoad, i));
  const applied = tree.coordinates.map((c, i) => at(drive, i) - c.damping * at(qd, i) - c.stiffness * (at(q, i) - c.springReference));
  const free = applied.map((value, i) => value - at(bias, i));
  const gamma = env.loops.length > 0 ? evaluateLoops(tree, env.loops, kin).cdd : [];
  // G q̈ = −γ for the loops (γ = Ġ q̇), 0 for the transmission couplings
  const target = [...gamma.map((value) => -value), ...env.couplings.map(() => 0)];
  const factorOf = factorization(env, q);
  if (env.stops.length > 0 || env.frictions.length > 0) {
    const contact = solveContacts(
      { stops: controls.stops ?? env.stops, frictions: env.frictions },
      n,
      q,
      qd,
      free,
      target,
      factorOf,
      controls.frictionLevels ?? env.frictions.map((axis) => axis.base),
    );
    return { qdd: contact.qdd, kin, wrenches, free, target, drive, contact };
  }
  const factor = factorOf();
  const qdd = factor.inverse(free);
  if (target.length === 0) return { qdd, kin, wrenches, free, target, drive, contact: null };
  const fix = factor.correction(target.map((value) => -value));
  return { qdd: qdd.map((value, i) => value - at(fix, i)), kin, wrenches, free, target, drive, contact: null };
}

/** Position residual of every loop equation at q. */
export function loopResidual(env: Environment, q: ArrayLike<number>): number[] {
  const n = env.tree.coordinates.length;
  return evaluateLoops(env.tree, env.loops, kinematics(env.tree, q, zeros(n), zeros(n))).c;
}

/** Position residual of every bilateral equation at q: the loops, then q_b − ratio · q_a of every coupling. */
function closureResidual(env: Environment, q: ArrayLike<number>): number[] {
  return [...(env.loops.length > 0 ? loopResidual(env, q) : []), ...env.couplings.map((c) => at(q, c.b) - c.ratio * at(q, c.a))];
}

/**
 * Newton projection of q onto the constraint manifold (loops and couplings; mass-weighted minimal change) and of qd onto its tangent space,
 * with the `held` coordinates (stuck friction axes) also at rest.
 */
export function project(env: Environment, q: number[], qd: number[], held: readonly number[] = []): void {
  if (bilateralRows(env) === 0 && held.length === 0) return;
  for (let iteration = 0; iteration < 4 && bilateralRows(env) > 0; iteration++) {
    const residual = closureResidual(env, q);
    if (residual.every((value) => Math.abs(value) < 1e-14)) break;
    const change = factorize(env, q).correction(residual);
    change.forEach((value, i) => {
      q[i] = at(q, i) - value;
    });
  }
  const rows = held.map((coordinate) => zeros(qd.length).map((_, k) => (k === coordinate ? 1 : 0)));
  const factor = factorize(env, q, rows);
  const fix = factor.correction(factor.jacobianTimes(qd));
  fix.forEach((value, i) => {
    qd[i] = at(qd, i) - value;
  });
}
