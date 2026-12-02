/**
 * Reference rigid-body engine (PHY-23 TR-DRV-26): minimal coordinates (one per tree joint), loop closures as hard constraints with Lagrange
 * multipliers and position / velocity projection after every accepted step, Dormand-Prince 5(4) at rtol 1e-9. It shares no code with the MuJoCo
 * adapter and implements the same port, so the same model run on both engines is a cross-check of the dynamics, not of the integrator alone.
 * Supported: revolute / prismatic tree joints, welded bodies, revolute and spherical loops, joint damping / stiffness / armature, point springs,
 * force laws (`loads`, evaluated continuously), speed servos (with gain scheduling), actuator blocks (held over each physics step), rigid
 * transmission couplings (q_b = ratio · q_a as hard rows; with backlash two one-sided gap-edge rows; a lossy one also a friction level on its input from the transmitted force), end stops (unilateral rows, MuJoCo's direct soft-limit law, events located by
 * bisection), constant dry joint friction (stick / slip, events located by bisection), loop forces and tree-joint reactions with their peaks.
 * With `options.energy` it also books the energy the plugin's ledger reads (applied and actuator work, friction / transmission / stop heat: `energyBooks.ts`).
 * Free 6-DOF root bodies (`freeBody.ts`): world linear + body angular velocity as MuJoCo, orientation chart re-centred after every accepted step.
 * Refused (ReferenceRefusal): a free body under another body, load-dependent friction levels, a ground plane (`model.ground`).
 */

import { elementAt } from '@lib/elementAt';
import { maxOf } from '@lib/arrayExtrema';
import {
  createSteppedSession,
  type PhysicsEngine,
  type SimulationModel,
  type SimulationState,
  type SimulationOptions,
  type SimulationTrace,
  transmissionLossLevel,
} from '@core/dynamics/physicsEngine';
import { compileLoops, constraintCount } from './constraints';
import { createEnergyBooks } from './energyBooks';
import { type ContactSolution, modeKey } from './contacts';
import {
  type Controls,
  type Environment,
  accelerations,
  bilateralRows,
  createEnvironment,
  factorize,
  loopResidual,
  project,
  servoForces,
  springStates,
  stateOf,
} from './dynamics';
import { recentreFreeBodies } from './freeBody';
import { MAX_SUBSTEPS, type RunBudget, integrate } from './dormandPrince';
import { type Kin, kinematics } from './kinematics';
import { type V3, ZERO3, at, quaternionOf, transpose3 } from './linalg';
import { add3, dot3 } from '@lib/vec3';
import { applyMat3, mulMat3 } from '@lib/axisRotation';
import type { Reactions } from './reactions';
import { createReactionTrace } from './reactionTrace';
import type { Stop } from './elements';
import { type StopInertiaStats, scheduledStops, stopsInReach } from './stopSchedule';
import { compileTree } from './tree';

export const REFERENCE_ENGINE_NAME = 'llull reference engine 1 (Dormand-Prince 5(4), rtol 1e-9)';
/** s: duration of a session's generator (never reached; its only sample is the start state). */
const SESSION_DURATION_S = 1e6;
const RTOL = 1e-9;
const ATOL = 1e-12;

const zeros = (n: number): number[] => new Array<number>(n).fill(0);

/** Smallest number of physics steps per reaction read that divides the sample stride and reads at least 50 times per sample interval. */
function reactionChunk(stride: number): number {
  for (let d = Math.max(1, Math.ceil(stride / 50)); d < stride; d++) if (stride % d === 0) return d;
  return stride;
}

interface ServoState {
  setpoint: number;
  stiffness: number;
  damping: number;
}

/** Kinetic and potential energy (potential from the start pose is subtracted by the caller). */
function energyOf(env: Environment, kin: Kin, q: ArrayLike<number>, qd: ArrayLike<number>): { kinetic: number; potential: number } {
  const { tree, model } = env;
  let kinetic = 0;
  let potential = 0;
  tree.bodies.forEach((body, i) => {
    const k = elementAt(kin.bodies, i);
    const inertia = mulMat3(mulMat3(k.rotation, body.inertia0), transpose3(k.rotation));
    kinetic += 0.5 * body.mass * dot3(k.v, k.v) + 0.5 * dot3(k.w, applyMat3(inertia, k.w));
    potential -= body.mass * dot3(model.gravity, k.x);
  });
  tree.coordinates.forEach((c, i) => {
    kinetic += 0.5 * c.armature * at(qd, i) ** 2;
    potential += 0.5 * c.stiffness * (at(q, i) - c.springReference) ** 2;
  });
  for (const state of springStates(env, kin)) {
    potential += 0.5 * state.stiffness * (state.length - state.freeLength) ** 2;
  }
  return { kinetic, potential };
}

function schedule(env: Environment, q: ArrayLike<number>, servos: ServoState[]): void {
  if (!env.model.servos.some((servo) => (servo.naturalFrequency ?? 0) > 0)) return;
  const factor = factorize(env, q);
  env.model.servos.forEach((servo, j) => {
    const wn = servo.naturalFrequency ?? 0;
    if (!(wn > 0)) return;
    const state = elementAt(servos, j);
    const unit = zeros(env.tree.coordinates.length);
    const coordinate = elementAt(env.servoCoordinates, j);
    unit[coordinate] = 1;
    let inertia = 1 / at(factor.inverse(unit), coordinate);
    if (servo.stiffness > 0) inertia = Math.min(inertia, (10 * servo.stiffness) / (wn * wn));
    if (!(inertia > 0) || !Number.isFinite(inertia)) return;
    state.stiffness = inertia * wn * wn;
    state.damping = 2 * inertia * wn;
  });
}

/** True when a per-step end stop is engaged in `contact`. */
const engagesPerStep = (env: Environment, contact: ContactSolution): boolean =>
  contact.mode.stops.some((on, i) => on && env.stops[i]?.perStep !== undefined);

/**
 * The whole run as a generator: it yields a reader of the current state after set-up and after every chunk of physics steps and returns the trace.
 * `stepped` (a `PhysicsSession`) makes every chunk one physics step, so a caller can feed new inputs between steps; `simulate` with
 * `sampleInterval` = `timestep` chunks the same way, which is why the two are bit-identical.
 */
function* runReference(
  model: SimulationModel,
  options: SimulationOptions,
  stepped: boolean,
): Generator<() => SimulationState, SimulationTrace, undefined> {
  const tree = compileTree(model);
  const env = createEnvironment(model, tree, compileLoops(model, tree));
  const n = tree.coordinates.length;
  const q = zeros(n);
  const qd = tree.coordinates.map((c) => c.initialVelocity);
  // every loop pin is defined at the t = 0 pose of both bodies, so the start pose is closed; the projection makes the start velocities consistent
  project(env, q, qd);
  const servos: ServoState[] = model.servos.map((servo, j) => {
    const coordinate = elementAt(env.servoCoordinates, j);
    const wn = servo.naturalFrequency ?? 0;
    const lead = wn > 0 ? 2 / wn : servo.stiffness > 0 ? servo.damping / servo.stiffness : 0;
    return { setpoint: at(q, coordinate) + lead * at(qd, coordinate), stiffness: servo.stiffness, damping: servo.damping };
  });
  const block = model.actuators;
  const actuatorCoordinates = (block?.joints ?? []).map((id) => tree.coordinates.findIndex((c) => c.jointId === id));
  let aux: Float64Array = block === undefined ? new Float64Array(0) : block.aux0.slice();
  const held = { jointForce: zeros(n), bodyForce: new Map<number, V3>(), bodyMoment: new Map<number, V3>() };
  const ledger = new Float64Array(block?.ledgerLayout.length ?? 0);

  const wantReactions = options.reactions === true;
  const steps = Math.round(options.duration / options.timestep);
  const stride = Math.max(1, Math.round(options.sampleInterval / options.timestep));
  // a model with held actuator forces or scheduled servos advances one physics step at a time; otherwise a whole sample interval at once
  const levelled = env.frictions.some((axis) => axis.dynamicIndex >= 0 || axis.losses.length > 0);
  const perStepStops = env.stops.some((stop) => stop.perStep !== undefined);
  const chunkSteps =
    stepped || block !== undefined || model.servos.length > 0 || levelled ? 1 : wantReactions ? reactionChunk(stride) : stride;
  const dt = options.timestep;
  const limits = (physicsSteps: number): Pick<RunBudget, 'maxEvents' | 'maxSubsteps'> => ({
    maxEvents: 64 * physicsSteps + 64,
    maxSubsteps: 200 * physicsSteps + 2_000,
  });
  const budget: RunBudget = { ...limits(steps), events: 0, substeps: 0 };

  const trace: SimulationTrace = {
    times: [],
    jointPosition: Object.fromEntries(tree.coordinates.filter((c) => !c.virtual).map((c) => [c.jointId, [] as number[]])),
    jointVelocity: Object.fromEntries(tree.coordinates.filter((c) => !c.virtual).map((c) => [c.jointId, [] as number[]])),
    bodyPosition: Object.fromEntries(tree.bodies.map((b) => [b.id, [] as V3[]])),
    bodyOrientation: Object.fromEntries(tree.bodies.map((b) => [b.id, [] as [number, number, number, number][]])),
    servoForce: Object.fromEntries(model.servos.map((s) => [s.id, [] as number[]])),
  };
  const bodyVelocity: Record<string, { linear: V3[]; angular: V3[] }> = Object.fromEntries(
    env.bodyStateIndices.map((i) => [elementAt(tree.bodies, i).id, { linear: [], angular: [] }]),
  );
  const energy = { kinetic: [] as number[], potential: [] as number[] };
  const books = options.energy === true ? createEnergyBooks(env) : null;
  const booked = { applied: [] as number[], actuator: [] as number[], heat: (books?.layout ?? []).map(() => [] as number[]) };
  let accumulators: number[] = new Array<number>(books?.size ?? 0).fill(0);
  const reactions = createReactionTrace(env, wantReactions);
  const hasContacts = env.stops.length > 0 || env.frictions.length > 0;
  const springTrace: Record<string, { length: number[]; velocity: number[]; force: number[] }> = Object.fromEntries(
    (model.springs ?? []).map((s) => [s.id, { length: [], velocity: [], force: [] }]),
  );
  const auxTrace: number[][] = Array.from({ length: block?.size ?? 0 }, () => []);
  const ledgerTrace: number[][] = Array.from({ length: ledger.length }, () => []);
  let potentialStart: number | null = null;
  let maxResidual = 0;

  const frictionLevels = new Float64Array(env.frictions.map((axis) => axis.base));
  let stopsNow: Stop[] | undefined;
  const controlsAt = (t0: number): ((t: number) => Controls) => {
    const setpoints = servos.map((s) => s.setpoint);
    const gains = servos.map((s) => ({ stiffness: s.stiffness, damping: s.damping }));
    return (t) => ({
      frictionLevels,
      ...(stopsNow === undefined ? {} : { stops: stopsNow }),
      jointForce: held.jointForce,
      bodyForce: held.bodyForce,
      bodyMoment: held.bodyMoment,
      servos: model.servos.map((servo, j) => ({
        setpoint: at(setpoints, j) + servo.targetVelocity * (t - t0),
        stiffness: elementAt(gains, j).stiffness,
        damping: elementAt(gains, j).damping,
      })),
    });
  };

  const record = (t: number, read: Reactions | null): void => {
    const kin = kinematics(tree, q, qd, zeros(n));
    trace.times.push(t);
    reactions.push(read);
    tree.coordinates.forEach((c, i) => {
      trace.jointPosition[c.jointId]?.push(at(q, i));
      trace.jointVelocity[c.jointId]?.push(at(qd, i));
    });
    tree.bodies.forEach((body, i) => {
      const k = elementAt(kin.bodies, i);
      trace.bodyPosition[body.id]?.push(k.x);
      trace.bodyOrientation[body.id]?.push(quaternionOf(k.rotation));
    });
    for (const i of env.bodyStateIndices) {
      const k = elementAt(kin.bodies, i);
      bodyVelocity[elementAt(tree.bodies, i).id]?.linear.push(k.v);
      bodyVelocity[elementAt(tree.bodies, i).id]?.angular.push(k.w);
    }
    const forces = servoForces(env, q, qd, controlsAt(t)(t));
    model.servos.forEach((servo, j) => trace.servoForce[servo.id]?.push(at(forces, j)));
    auxTrace.forEach((series, slot) => series.push(at(aux, slot)));
    ledgerTrace.forEach((series, entry) => series.push(at(ledger, entry)));
    if (options.energy === true) {
      const { kinetic, potential } = energyOf(env, kin, q, qd);
      potentialStart ??= potential;
      energy.kinetic.push(kinetic);
      energy.potential.push(potential - potentialStart);
      booked.applied.push(at(accumulators, 0));
      booked.actuator.push(at(accumulators, 1));
      books?.heat(accumulators, q).forEach((joules, k) => booked.heat[k]?.push(joules));
      for (const state of springStates(env, kin)) {
        const series = springTrace[state.id];
        series?.length.push(state.length);
        series?.velocity.push(state.rate);
        series?.force.push(state.magnitude);
      }
    }
  };

  const advanceActuators = (t: number, previousVelocity: number[]): void => {
    if (block === undefined) return;
    const midPosition = q.map((value, i) => value + 0.5 * dt * at(qd, i));
    const midVelocity = qd.map((value, i) => value + 0.5 * (value - at(previousVelocity, i)));
    const state = stateOf(env, t + 0.5 * dt, midPosition, midVelocity, kinematics(tree, midPosition, midVelocity, zeros(n)));
    const out = block.advance(state, aux, dt);
    aux = out.aux;
    held.jointForce.fill(0);
    out.jointForces.forEach((force, k) => {
      const coordinate = at(actuatorCoordinates, k);
      if (coordinate >= 0) held.jointForce[coordinate] = at(held.jointForce, coordinate) + force;
    });
    out.ledger.forEach((joules, k) => {
      ledger[k] = elementAt(ledger, k) + joules;
    });
    held.bodyForce.clear();
    held.bodyMoment.clear();
    for (const { body, force } of out.bodyForces) {
      const index = tree.indexOf.get(body);
      if (index !== undefined) held.bodyForce.set(index, add3(held.bodyForce.get(index) ?? ZERO3, force));
    }
    for (const { body, moment } of out.bodyMoments ?? []) {
      const index = tree.indexOf.get(body);
      if (index !== undefined) held.bodyMoment.set(index, add3(held.bodyMoment.get(index) ?? ZERO3, moment));
    }
  };

  /** The force the loads, held actuators and servos put on a coordinate at the start of a step (what MuJoCo calls applied + actuator). */
  const appliedAt = (t0: number, state: ReturnType<typeof stateOf>, coordinate: number): number => {
    const controls = controlsAt(t0)(t0);
    const servoLoad = servoForces(env, q, qd, controls).reduce(
      (sum, force, j) => sum + (elementAt(env.servoCoordinates, j) === coordinate ? force : 0),
      0,
    );
    const jointId = elementAt(tree.coordinates, coordinate).jointId;
    return (model.loads(state).jointForces[jointId] ?? 0) + at(held.jointForce, coordinate) + servoLoad;
  };

  /**
   * The friction level of every axis for the step starting at t0: constant friction + the joint-physics level at the start-of-step state
   * (the mode read with the levels of the step before, as MuJoCo's written level) + the loss of every lossy transmission leaving the axis,
   * scheduled from the force the coupling transmitted in the solve of the step before (its multiplier times the row coefficient `ratio`).
   */
  const setFrictionLevels = (t0: number): void => {
    if (!levelled) return;
    const physics = model.jointPhysics;
    const state = stateOf(env, t0, q, qd, kinematics(tree, q, qd, zeros(n)));
    const contact = accelerations(env, t0, q, qd, controlsAt(t0)(t0)).contact;
    const mode = contact?.mode.friction ?? [];
    const loopRows = constraintCount(env.loops);
    const frictionJoints = physics?.frictionJoints ?? [];
    const saturated = new Uint8Array(frictionJoints.length);
    env.frictions.forEach((axis, i) => {
      if (axis.dynamicIndex >= 0) saturated[axis.dynamicIndex] = at(frictionLevels, i) > 0 && at(mode, i) !== 0 ? 1 : 0;
    });
    const observed = { radialLoad: new Float64Array(saturated.length), bendingMoment: new Float64Array(saturated.length), saturated };
    const levels = physics === undefined ? new Float64Array(0) : physics.frictionLevel(state, observed);
    env.frictions.forEach((axis, i) => {
      const extra = axis.dynamicIndex < 0 ? 0 : (levels[axis.dynamicIndex] ?? 0);
      let lost = 0;
      if (books !== null && axis.dynamicIndex >= 0) books.dynamicLevel[i] = Number.isFinite(extra) ? Math.max(0, extra) : 0;
      for (const k of axis.losses) {
        const loss = elementAt(env.losses, k);
        // the force the coupling puts on its input: −Σ λ · row[a] over its rigid row, or over the two edge rows of a backlash
        const torque =
          loss.row >= 0
            ? loss.ratio * (contact?.lambda[loopRows + loss.row] ?? 0)
            : -loss.stops.reduce((sum, i) => sum + (contact?.stopForce[i] ?? 0) * at(elementAt(env.stops, i).row, loss.coordinate), 0);
        const level = transmissionLossLevel(loss.efficiency, torque, at(qd, axis.coordinate), appliedAt(t0, state, axis.coordinate));
        if (books !== null) books.lossLevel[k] = level;
        lost += level;
      }
      if (books !== null && !Number.isFinite(lost)) for (const k of axis.losses) books.lossLevel[k] = 0;
      frictionLevels[i] = axis.base + (Number.isFinite(extra) ? Math.max(0, extra) : 0) + (Number.isFinite(lost) ? lost : 0);
    });
  };

  const stopStats: Record<string, StopInertiaStats> = {};
  /** The stops of the step starting at t0 with `span` seconds: measured when one is in reach (the step is then one physics step), else undefined. */
  const measureStops = (t0: number, span: number, force = false): Stop[] | undefined => {
    if (!perStepStops) return undefined;
    if (force) return scheduledStops(env, q, dt, stopStats);
    const { qdd } = accelerations(env, t0, q, qd, controlsAt(t0)(t0));
    return stopsInReach(env.stops, q, qd, qdd, span) ? scheduledStops(env, q, dt, stopStats) : undefined;
  };
  stopsNow = measureStops(0, dt);
  record(0, reactions.read(0, q, qd, controlsAt(0)(0)));
  const readState = (time: number) => (): SimulationState => stateOf(env, time, q, qd, kinematics(tree, q, qd, zeros(n)));
  yield readState(0);
  let previousVelocity = qd.slice();
  let trial = dt;
  /** Set when an unmeasured multi-step chunk engaged a per-step stop mid-chunk: the chunk is redone one measured step at a time. */
  let redoSingly = false;
  for (let step = 0; step < steps; ) {
    // chunks stay on multiples of chunkSteps so the samples stay on the stride after one-step chunks near a stop
    const single = redoSingly;
    redoSingly = false;
    const planned = single ? 1 : Math.min(chunkSteps - (step % chunkSteps), steps - step);
    const t0 = step * dt;
    advanceActuators(t0, previousVelocity);
    previousVelocity = qd.slice();
    schedule(env, q, servos);
    stopsNow = measureStops(t0, planned * dt, single);
    const count = stopsNow === undefined ? planned : 1;
    const span = count * dt;
    setFrictionLevels(t0);
    const controls = controlsAt(t0);
    const y = [...q, ...qd, ...accumulators];
    const watch = perStepStops && stopsNow === undefined && count > 1;
    const pending: ContactSolution[] = [];
    let engaged = false;
    const before = {
      events: budget.events,
      substeps: budget.substeps,
      residual: maxResidual,
      trial,
      charts: tree.bodies.map((b) => b.chart?.base),
    };
    trial = integrate(
      (t, state) => {
        const position = state.slice(0, n);
        const velocity = state.slice(n, 2 * n);
        const evaluation = accelerations(env, t, position, velocity, controls(t));
        return [...velocity, ...evaluation.qdd, ...(books === null ? [] : books.power(evaluation, velocity, held.jointForce))];
      },
      y,
      t0,
      t0 + span,
      Math.min(trial, span),
      {
        rtol: RTOL,
        atol: ATOL,
        controlled: 2 * n,
        maxSubsteps: MAX_SUBSTEPS,
        budgets: [budget, { ...limits(count), events: 0, substeps: 0 }],
        ...(hasContacts
          ? {
              mode: (t: number, state: readonly number[]): string => {
                const contact = accelerations(env, t, state.slice(0, n), state.slice(n, 2 * n), controls(t)).contact;
                return contact === null ? '' : modeKey(contact.mode);
              },
            }
          : {}),
        afterStep: (next, t) => {
          recentreFreeBodies(tree, next);
          if (bilateralRows(env) === 0 && !hasContacts) return;
          const position = next.slice(0, n);
          const velocity = next.slice(n, 2 * n);
          if (env.loops.length > 0) maxResidual = Math.max(maxResidual, maxOf(loopResidual(env, position).map(Math.abs)));
          const stuck: number[] = [];
          if (hasContacts) {
            const contact = accelerations(env, t, position, velocity, controls(t)).contact;
            contact?.mode.friction.forEach((state, i) => state === 0 && stuck.push(elementAt(env.frictions, i).coordinate));
            if (watch && contact !== null && engagesPerStep(env, contact)) engaged = true;
            if (options.energy === true && contact !== null) {
              if (watch) pending.push(contact);
              else reactions.stops(contact);
            }
          }
          project(env, position, velocity, stuck);
          position.forEach((value, i) => {
            next[i] = value;
          });
          velocity.forEach((value, i) => {
            next[n + i] = value;
          });
          // the projection may move the free-body angles off the chart centre (loops, couplings, stuck friction): refolded here only with loops so loop-free models keep their bits; otherwise the next step's recentre folds them
          if (env.loops.length > 0) recentreFreeBodies(tree, next);
        },
      },
    );
    if (engaged) {
      // the stop was entered inside an unmeasured chunk and ran on its start-pose values: discard the chunk and redo it measured, one step at a time
      Object.assign(budget, { events: before.events, substeps: before.substeps });
      maxResidual = before.residual;
      trial = before.trial;
      tree.bodies.forEach((b, i) => {
        const base = before.charts[i];
        if (b.chart !== undefined && base !== undefined) b.chart.base = base;
      });
      redoSingly = true;
      continue;
    }
    pending.forEach((contact) => reactions.stops(contact));
    for (let i = 0; i < n; i++) {
      q[i] = at(y, i);
      qd[i] = at(y, n + i);
    }
    accumulators = y.slice(2 * n);
    model.servos.forEach((servo, j) => {
      const state = elementAt(servos, j);
      const coordinate = elementAt(env.servoCoordinates, j);
      const end = state.setpoint + servo.targetVelocity * span;
      if (servo.targetVelocity === 0 || !(state.stiffness > 0)) {
        state.setpoint = end;
        return;
      }
      const centre = at(q, coordinate) + (state.damping * at(qd, coordinate)) / state.stiffness;
      const reach = servo.maxForce / state.stiffness;
      state.setpoint = Math.min(centre + reach, Math.max(centre - reach, end));
    });
    const tEnd = (step + count) * dt;
    const read = reactions.read(tEnd, q, qd, controls(tEnd));
    if (step + count >= steps || (step + count) % stride === 0) record(tEnd, read);
    step += count;
    yield readState(step * dt);
  }
  return {
    ...trace,
    ...(env.bodyStateIndices.length > 0 ? { bodyVelocity } : {}),
    ...(options.energy === true
      ? {
          energy: { ...energy, appliedWork: booked.applied },
          ...(block === undefined ? {} : { actuatorWork: booked.actuator }),
          ...(books?.layout == null ? {} : { heat: { layout: books.layout, joules: booked.heat } }),
          ...((model.springs ?? []).length > 0 ? { springs: springTrace } : {}),
        }
      : {}),
    ...(block !== undefined ? { aux: auxTrace, ledger: ledgerTrace } : {}),
    ...(env.loops.length > 0 ? { loopResidual: maxResidual } : {}),
    ...(perStepStops ? { stopInertia: stopStats } : {}),
    ...reactions.result(options.energy === true),
  };
}

/** The reference engine: install it as `ctx.physicsReference` (composition roots only). */
export function createReferencePhysics(): PhysicsEngine {
  return {
    name: REFERENCE_ENGINE_NAME,
    simulate: (model, options) => {
      const run = runReference(model, options, false);
      for (;;) {
        const step = run.next();
        if (step.done === true) return step.value;
      }
    },
    session: (model, timestep) =>
      createSteppedSession(model, timestep, (stepped) =>
        // a session never ends and records nothing past the start state
        runReference(stepped, { duration: SESSION_DURATION_S, timestep, sampleInterval: SESSION_DURATION_S }, true),
      ),
  };
}
