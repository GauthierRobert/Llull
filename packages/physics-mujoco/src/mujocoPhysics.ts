/**
 * MuJoCo (Google DeepMind, C, official WASM build `@mujoco/mujoco`) behind the core `PhysicsEngine` interface. Generalised-coordinate
 * multibody dynamics: joints are exact (no drift between linked parts), transmissions are equality constraints (limited tendons with backlash).
 */

import {
  createSteppedSession,
  SimulationDivergedError,
  type PhysicsEngine,
  type SimulationModel,
  type SimulationOptions,
  type SimulationState,
  type SimulationTrace,
  type StepPeak,
} from '@core/dynamics/physicsEngine';
import type { Quaternion, Vec3 } from '@core/model/vectors';
import { OBJECT_BODY, OBJECT_JOINT, OBJECT_TENDON, type MjData, type MjModel, type MujocoModule } from './bindings';
import { jointReaction, loopReader, loopSlots, type ReactionSlot } from './constraintForces';
import { createConstraintPhysics, type ConstraintPhysics } from './constraintPhysics';
import { springTendonName, toMjcf } from './mjcf';
import { createServoSchedule } from './servoSchedule';
import { createStopSchedule } from './stopSchedule';
import { createBodyStateReader, type BodyStateReader } from './bodyKinematics';
import { relativeQuaternion } from '@lib/quaternion';

interface JointSlot {
  readonly id: string;
  readonly qpos: number;
  readonly dof: number;
}

function lookup(mujoco: MujocoModule, model: MjModel, type: number, name: string): number {
  const index = mujoco.mj_name2id(model, type, name);
  if (index < 0) throw new Error(`MuJoCo model has no element '${name}'.`);
  return index;
}

/**
 * The whole run as a generator: it yields a reader of the current state after set-up and after every physics step (a `PhysicsSession` drives it
 * step by step, `simulate` to the end) and returns the trace; closing it runs the `finally` that frees the MuJoCo model and data.
 */
function* runSimulation(
  mujoco: MujocoModule,
  model: SimulationModel,
  options: SimulationOptions,
): Generator<() => SimulationState, SimulationTrace, undefined> {
  const mjModel = mujoco.MjModel.from_xml_string(toMjcf(model, options.timestep));
  const data = new mujoco.MjData(mjModel);
  try {
    const joints: JointSlot[] = model.bodies.flatMap((body) => {
      if (body.joint === null) return [];
      const index = lookup(mujoco, mjModel, OBJECT_JOINT, body.joint.id);
      return [{ id: body.joint.id, qpos: mjModel.jnt_qposadr[index] ?? 0, dof: mjModel.jnt_dofadr[index] ?? 0 }];
    });
    const bodies = model.bodies.map((body) => ({ id: body.id, index: lookup(mujoco, mjModel, OBJECT_BODY, body.id) }));
    for (const body of model.bodies) if (body.joint !== null) data.qvel[jointDof(joints, body.joint.id)] = body.joint.initialVelocity;
    model.bodies.forEach((body, i) => setInitialTwist(mjModel, data, body, bodies[i]?.index ?? 0));
    mujoco.mj_forward(mjModel, data);
    const initialOrientation = new Map(bodies.map(({ id, index }) => [id, readQuaternion(data, index)]));
    const stateBodies = new Set(model.bodyStates ?? []);
    const bodyReader = createBodyStateReader(
      mujoco,
      mjModel,
      data,
      bodies.filter((body) => stateBodies.has(body.id)),
      initialOrientation,
    );
    const bodyVelocity: Record<string, { linear: Vec3[]; angular: Vec3[] }> = Object.fromEntries(
      bodies.filter((body) => stateBodies.has(body.id)).map((body) => [body.id, { linear: [], angular: [] }]),
    );
    const wantReactions = options.reactions === true;
    const slots = loopSlots(mujoco, mjModel, model.loops);
    const reader = loopReader(slots);
    const reactionSlots: ReactionSlot[] = wantReactions
      ? model.bodies.flatMap((body, i) =>
          body.joint === null
            ? []
            : [
                {
                  jointId: body.joint.id,
                  bodyIndex: bodies[i]?.index ?? 0,
                  jointIndex: lookup(mujoco, mjModel, OBJECT_JOINT, body.joint.id),
                },
              ],
        )
      : [];
    const loopForce: Record<string, Vec3[]> = Object.fromEntries(model.loops.map((loop) => [loop.id, []]));
    const reaction: Record<string, { force: Vec3[]; moment: Vec3[] }> = Object.fromEntries(
      reactionSlots.map((slot) => [slot.jointId, { force: [], moment: [] }]),
    );
    let residual = 0;
    const trace: SimulationTrace = {
      times: [],
      jointPosition: Object.fromEntries(joints.map((joint) => [joint.id, []])),
      jointVelocity: Object.fromEntries(joints.map((joint) => [joint.id, []])),
      bodyPosition: Object.fromEntries(bodies.map((body) => [body.id, []])),
      bodyOrientation: Object.fromEntries(bodies.map((body) => [body.id, []])),
      servoForce: Object.fromEntries(model.servos.map((servo) => [servo.id, []])),
    };
    const energy = { kinetic: [] as number[], potential: [] as number[], appliedWork: [] as number[] };
    const springs = (model.springs ?? []).map((spring) => ({
      spring,
      index: lookup(mujoco, mjModel, OBJECT_TENDON, springTendonName(spring.id)),
    }));
    const springTrace: Record<string, { length: number[]; velocity: number[]; force: number[] }> = Object.fromEntries(
      springs.map(({ spring }) => [spring.id, { length: [], velocity: [], force: [] }]),
    );
    const initialPosition = new Map(joints.map((joint) => [joint.id, data.qpos[joint.qpos] ?? 0]));
    const constraint = createConstraintPhysics(
      mujoco,
      mjModel,
      model,
      joints,
      new Map(model.bodies.flatMap((body, i) => (body.joint === null ? [] : [[body.joint.id, bodies[i]?.index ?? 0] as const]))),
      initialPosition,
      options.energy === true,
    );
    const heatTrace: number[][] = Array.from({ length: constraint?.layout.length ?? 0 }, () => []);
    const servoJoints = model.servos.map((servo) => joints.find((slot) => slot.id === servo.joint));
    const schedule = createServoSchedule(
      mujoco,
      mjModel,
      data,
      model,
      servoJoints.map((joint) => joint?.dof),
    );
    let appliedWork = 0;
    // with joint physics / transmissions the servo work of a step is settled after the next forward pass (the force at the END state, not the last RK4 stage)
    let pendingServo: { before: StepWorkBasis; position: number[] } | null = null;
    const settleServo = (): void => {
      if (pendingServo === null) return;
      appliedWork += servoWork(data, servoJoints, pendingServo.before, pendingServo.position);
      pendingServo = null;
    };
    const block = model.actuators;
    let aux: Float64Array = block === undefined ? new Float64Array(0) : block.aux0.slice();
    const auxTrace: number[][] = Array.from({ length: block?.size ?? 0 }, () => []);
    const ledgerCumulative = new Float64Array(block?.ledgerLayout.length ?? 0);
    const ledgerTrace: number[][] = Array.from({ length: block?.ledgerLayout.length ?? 0 }, () => []);
    const actuatorJoints = (block?.joints ?? []).map((id) => jointIndex(joints, id));
    const actuatorForce = new Float64Array(actuatorJoints.length);
    const actuatorWorkTrace: number[] = [];
    let actuatorWork = 0;
    model.servos.forEach((servo, i) => {
      data.ctrl[i] = servo.targetVelocity;
      // the set-point starts where the servo force is zero at the joint's start state: q + damping · v / stiffness, which is q + 2 v / wn
      // for a scheduled servo whatever the inertia (kv / kp = 2 / wn), so it does not wait for the first measurement
      const joint = joints.find((slot) => slot.id === servo.joint);
      const lead =
        (servo.naturalFrequency ?? 0) > 0 ? 2 / (servo.naturalFrequency ?? 1) : servo.stiffness > 0 ? servo.damping / servo.stiffness : 0;
      data.act[i] = joint === undefined ? 0 : (data.qpos[joint.qpos] ?? 0) + lead * (data.qvel[joint.dof] ?? 0);
    });
    const stopSchedule = createStopSchedule(mujoco, mjModel, data, model);
    schedule.update();
    stopSchedule.update();
    const peaks: Record<string, { force: StepPeak; moment: StepPeak | null }> = {};
    const keepPeak = (id: string, force: Vec3, moment: Vec3 | null): void => {
      const [f, m] = [Math.hypot(force[0], force[1], force[2]), moment === null ? 0 : Math.hypot(moment[0], moment[1], moment[2])];
      const held = peaks[id];
      const forceUp = held === undefined || f > held.force.value;
      const momentUp = moment !== null && (held?.moment == null || m > held.moment.value);
      if (!forceUp && !momentUp) return; // the common case: no allocation per step
      peaks[id] = {
        force: forceUp || held === undefined ? { value: f, timeS: data.time } : held.force,
        moment: moment === null ? null : momentUp || held?.moment == null ? { value: m, timeS: data.time } : held.moment,
      };
    };
    interface Reactions {
      readonly loops: Vec3[];
      readonly joints: { force: Vec3; moment: Vec3 }[];
    }
    // constraint forces of the current state: forward pass, redundant multipliers removed, then the inverse dynamics that fills cfrc_int
    const readReactions = (): Reactions => {
      mujoco.mj_forward(mjModel, data);
      reader.dropRedundantForces(mjModel, data);
      mujoco.mj_rnePostConstraint(mjModel, data);
      const loops = reader.forces(data);
      const joints = reactionSlots.map((slot) => jointReaction(mjModel, data, slot));
      loops.forEach((force, i) => keepPeak(model.loops[i]?.id ?? '', force, null));
      reactionSlots.forEach((slot, i) => keepPeak(slot.jointId, joints[i]?.force ?? [0, 0, 0], joints[i]?.moment ?? [0, 0, 0]));
      return { loops, joints };
    };
    const pushReactions = (read: Reactions): void => {
      read.loops.forEach((force, i) => loopForce[model.loops[i]?.id ?? '']?.push(force));
      reactionSlots.forEach((slot, i) => {
        reaction[slot.jointId]?.force.push(read.joints[i]?.force ?? [0, 0, 0]);
        reaction[slot.jointId]?.moment.push(read.joints[i]?.moment ?? [0, 0, 0]);
      });
    };
    mujoco.mj_forward(mjModel, data); // actuator forces of the start state, with the set-points above
    const record = (read?: Reactions): void => {
      trace.times.push(data.time);
      // a kinematics pass of the sampled state (it also makes xpos / xquat below those of the sample, not of the last RK4 stage)
      if (bodyReader !== null)
        for (const [id, velocity] of Object.entries(bodyReader.sample())) {
          bodyVelocity[id]?.linear.push(velocity.linear);
          bodyVelocity[id]?.angular.push(velocity.angular);
        }
      auxTrace.forEach((series, slot) => series.push(aux[slot] ?? 0));
      ledgerTrace.forEach((series, entry) => series.push(ledgerCumulative[entry] ?? 0));
      if (options.energy === true && block !== undefined) actuatorWorkTrace.push(actuatorWork);
      for (const joint of joints) {
        trace.jointPosition[joint.id]?.push((data.qpos[joint.qpos] ?? 0) - (initialPosition.get(joint.id) ?? 0));
        trace.jointVelocity[joint.id]?.push(data.qvel[joint.dof] ?? 0);
      }
      // mj_step leaves the actuator force and the energy of its last RK4 stage (a predicted state, not the sampled one): re-evaluate at the
      // sample, once (a reactions read has just done it)
      if ((model.servos.length > 0 || options.energy === true) && read === undefined) mujoco.mj_forward(mjModel, data);
      model.servos.forEach((servo, i) => trace.servoForce[servo.id]?.push(data.actuator_force[i] ?? 0));
      if (options.energy === true) {
        settleServo();
        constraint?.sample(data).forEach((joules, k) => heatTrace[k]?.push(joules));
        energy.potential.push(data.energy[0] ?? 0);
        energy.kinetic.push(data.energy[1] ?? 0);
        energy.appliedWork.push(appliedWork);
        for (const { spring, index } of springs) {
          const [length, velocity] = [data.ten_length[index] ?? 0, data.ten_velocity[index] ?? 0];
          const entry = springTrace[spring.id];
          entry?.length.push(length);
          entry?.velocity.push(velocity);
          entry?.force.push(spring.stiffness * (length - spring.freeLength) + spring.damping * velocity);
        }
      }
      for (const { id, index } of bodies) {
        const xpos = data.xpos;
        trace.bodyPosition[id]?.push([xpos[3 * index] ?? 0, xpos[3 * index + 1] ?? 0, xpos[3 * index + 2] ?? 0]);
        const start = initialOrientation.get(id) ?? [1, 0, 0, 0];
        trace.bodyOrientation[id]?.push(relativeQuaternion(readQuaternion(data, index), start));
      }
      if (wantReactions) pushReactions(read ?? readReactions());
    };
    const steps = Math.round(options.duration / options.timestep);
    const stride = Math.max(1, Math.round(options.sampleInterval / options.timestep));
    // Reaction peaks are tracked between samples at up to PEAK_RESOLUTION × the sample rate (every step when samples are that close):
    // a reaction read is a full forward pass, so reading every step would double the cost of the run.
    const peakStride = Math.max(1, Math.ceil(stride / PEAK_RESOLUTION));
    record();
    const readState = (): SimulationState => ({
      time: data.time,
      jointPosition: Object.fromEntries(
        joints.map((joint) => [joint.id, (data.qpos[joint.qpos] ?? 0) - (initialPosition.get(joint.id) ?? 0)]),
      ),
      jointVelocity: Object.fromEntries(joints.map((joint) => [joint.id, data.qvel[joint.dof] ?? 0])),
      ...(bodyReader === null ? {} : { bodies: bodyReader.current() }),
    });
    yield readState;
    let previousVelocity = joints.map((joint) => data.qvel[joint.dof] ?? 0);
    for (let step = 1; step <= steps; step++) {
      const applied = applyLoads(model, data, {
        joints,
        bodies,
        initialPosition,
        previousVelocity,
        timestep: options.timestep,
        bodyReader,
      });
      previousVelocity = applied.velocity;
      if (block !== undefined) {
        const out = block.advance(applied.state, aux, options.timestep);
        aux = out.aux;
        out.jointForces.forEach((force, k) => {
          const dof = joints[actuatorJoints[k] ?? 0]?.dof ?? 0;
          data.qfrc_applied[dof] = (data.qfrc_applied[dof] ?? 0) + force;
          actuatorForce[k] = force;
        });
        out.ledger.forEach((energy, k) => {
          ledgerCumulative[k] = (ledgerCumulative[k] ?? 0) + energy;
        });
        for (const { body, force } of out.bodyForces) addBodyWrench(data, bodies, body, 0, force);
        for (const { body, moment } of out.bodyMoments ?? []) addBodyWrench(data, bodies, body, 3, moment);
      }
      schedule.update();
      stopSchedule.update();
      constraint?.prepare(data);
      settleServo();
      const before = options.energy === true ? stepWorkBasis(data, joints, servoJoints) : null;
      mujoco.mj_step(mjModel, data);
      constraint?.finish(data);
      if (before !== null) {
        appliedWork += stepWork(data, joints, before, constraint === null ? servoJoints : []);
        if (constraint !== null)
          pendingServo = { before, position: servoJoints.map((joint) => (joint === undefined ? 0 : (data.qpos[joint.qpos] ?? 0))) };
        actuatorJoints.forEach((slot, k) => {
          actuatorWork += (actuatorForce[k] ?? 0) * ((data.qpos[joints[slot]?.qpos ?? 0] ?? 0) - (before.position[slot] ?? 0));
        });
      }
      if (!data.qvel.every(Number.isFinite)) throw new SimulationDivergedError(data.time);
      // anti-windup: after the step the set-point never leads the joint by more than the servo force limit allows (force = kp (act - q) - kv v);
      // a position hold (target speed 0) keeps its set-point
      model.servos.forEach((servo, i) => {
        const joint = servoJoints[i];
        const gain = schedule.gains[i];
        if (joint === undefined || gain === undefined || servo.targetVelocity === 0 || !(gain.stiffness > 0)) return;
        const centre = (data.qpos[joint.qpos] ?? 0) + (gain.damping * (data.qvel[joint.dof] ?? 0)) / gain.stiffness;
        const reach = servo.maxForce / gain.stiffness;
        data.act[i] = Math.min(centre + reach, Math.max(centre - reach, data.act[i] ?? 0));
      });
      if (slots.length > 0) residual = Math.max(residual, reader.residual(data));
      const sampled = step % stride === 0 || step === steps;
      if (wantReactions && (sampled || step % peakStride === 0)) {
        const read = readReactions();
        if (sampled) record(read);
      } else if (sampled) record();
      yield readState;
    }
    return finishTrace(options, {
      trace,
      bodyReader,
      bodyVelocity,
      energy,
      springs: springs.length > 0 ? springTrace : null,
      constraint,
      heatTrace,
      block,
      auxTrace,
      ledgerTrace,
      actuatorWorkTrace,
      wantReactions,
      reaction,
      peaks,
      loopForce: slots.length > 0 ? loopForce : null,
      residual: slots.length > 0 ? residual : null,
      stopInertia: stopSchedule.stats(),
    });
  } finally {
    data.delete();
    mjModel.delete();
  }
}

interface TraceParts {
  readonly trace: SimulationTrace;
  readonly bodyReader: BodyStateReader | null;
  readonly bodyVelocity: NonNullable<SimulationTrace['bodyVelocity']>;
  readonly energy: { kinetic: number[]; potential: number[]; appliedWork: number[] };
  readonly springs: NonNullable<SimulationTrace['springs']> | null;
  readonly constraint: ConstraintPhysics | null;
  readonly heatTrace: number[][];
  readonly block: SimulationModel['actuators'];
  readonly auxTrace: number[][];
  readonly ledgerTrace: number[][];
  readonly actuatorWorkTrace: number[];
  readonly wantReactions: boolean;
  readonly reaction: NonNullable<SimulationTrace['jointReaction']>;
  readonly peaks: NonNullable<SimulationTrace['reactionPeaks']>;
  /** Null when the model has no loops. */
  readonly loopForce: NonNullable<SimulationTrace['loopForce']> | null;
  /** Null when the model has no loops. */
  readonly residual: number | null;
  readonly stopInertia: SimulationTrace['stopInertia'];
}

/** The finished trace: the recorded series plus the optional blocks the run was asked for. */
function finishTrace(options: SimulationOptions, parts: TraceParts): SimulationTrace {
  const { trace, bodyReader, bodyVelocity, energy, springs, constraint, heatTrace, block, auxTrace, ledgerTrace, actuatorWorkTrace } =
    parts;
  const { wantReactions, reaction, peaks, loopForce, residual } = parts;
  const potentialStart = energy.potential[0] ?? 0;
  return {
    ...trace,
    ...(bodyReader === null ? {} : { bodyVelocity }),
    ...(options.energy === true
      ? {
          energy: { kinetic: energy.kinetic, potential: energy.potential.map((p) => p - potentialStart), appliedWork: energy.appliedWork },
          ...(springs !== null ? { springs } : {}),
          ...(constraint === null ? {} : { heat: { layout: constraint.layout, joules: heatTrace }, stops: constraint.stops() }),
        }
      : {}),
    ...(block === undefined
      ? {}
      : { aux: auxTrace, ledger: ledgerTrace, ...(options.energy === true ? { actuatorWork: actuatorWorkTrace } : {}) }),
    ...(wantReactions ? { jointReaction: reaction, reactionPeaks: peaks, ...(loopForce !== null ? { loopForce } : {}) } : {}),
    ...(residual !== null ? { loopResidual: residual } : {}),
    ...(parts.stopInertia === undefined ? {} : { stopInertia: parts.stopInertia }),
  };
}

interface StepWorkBasis {
  readonly position: number[];
  readonly appliedForce: number[];
  readonly servoForce: number[];
  readonly servoPosition: number[];
}

/** State before a step that the work of the applied loads and servos is measured against. */
function stepWorkBasis(data: MjData, joints: readonly JointSlot[], servoJoints: readonly (JointSlot | undefined)[]): StepWorkBasis {
  return {
    position: joints.map((joint) => data.qpos[joint.qpos] ?? 0),
    appliedForce: joints.map((joint) => data.qfrc_applied[joint.dof] ?? 0),
    servoForce: servoJoints.map((_, i) => data.actuator_force[i] ?? 0),
    servoPosition: servoJoints.map((joint) => (joint === undefined ? 0 : (data.qpos[joint.qpos] ?? 0))),
  };
}

/**
 * Work (J) of the step just taken: applied generalised forces are constant over a step, so W = F · dq; a servo's force varies, so the
 * mean of its value before and after the step times the joint displacement.
 */
function stepWork(
  data: MjData,
  joints: readonly JointSlot[],
  before: StepWorkBasis,
  servoJoints: readonly (JointSlot | undefined)[],
): number {
  let work = 0;
  joints.forEach((joint, i) => {
    work += (before.appliedForce[i] ?? 0) * ((data.qpos[joint.qpos] ?? 0) - (before.position[i] ?? 0));
  });
  servoJoints.forEach((joint, i) => {
    if (joint === undefined) return;
    const mean = 0.5 * ((before.servoForce[i] ?? 0) + (data.actuator_force[i] ?? 0));
    work += mean * ((data.qpos[joint.qpos] ?? 0) - (before.servoPosition[i] ?? 0));
  });
  return work;
}

/** Work of the servos over a step whose end state was evaluated by a forward pass: the mean of the force before and at the end times the displacement. */
function servoWork(
  data: MjData,
  servoJoints: readonly (JointSlot | undefined)[],
  before: StepWorkBasis,
  position: readonly number[],
): number {
  let work = 0;
  servoJoints.forEach((joint, i) => {
    if (joint === undefined) return;
    work += 0.5 * ((before.servoForce[i] ?? 0) + (data.actuator_force[i] ?? 0)) * ((position[i] ?? 0) - (before.servoPosition[i] ?? 0));
  });
  return work;
}

/** s: duration of a session's generator (never reached; its only sample is the start state). */
const SESSION_DURATION_S = 1e9;

/** Reaction reads per sample interval when tracking peaks between samples. */
const PEAK_RESOLUTION = 50;

function jointIndex(joints: readonly JointSlot[], id: string): number {
  const index = joints.findIndex((joint) => joint.id === id);
  if (index < 0) throw new Error(`actuator joint '${id}' is not a moving joint of the model`);
  return index;
}

/** Add `vector` to `xfrc_applied` of body `id` at `offset` (0 = force, 3 = moment); a body outside the model gets nothing. */
function addBodyWrench(data: MjData, bodies: readonly { id: string; index: number }[], id: string, offset: 0 | 3, vector: Vec3): void {
  const index = bodies.find((entry) => entry.id === id)?.index;
  if (index === undefined) return;
  for (let axis = 0; axis < 3; axis++) {
    const slot = 6 * index + offset + axis;
    data.xfrc_applied[slot] = (data.xfrc_applied[slot] ?? 0) + (vector[axis] ?? 0);
  }
}

/**
 * Initial twist of a free body: its freejoint sits at the centre of mass with qvel = [linear (world axes), angular (body axes)], and the body
 * axes are the world axes at t = 0, so both go in as given.
 */
function setInitialTwist(model: MjModel, data: MjData, body: SimulationModel['bodies'][number], index: number): void {
  const twist = body.initialTwist;
  if (twist === undefined || body.joint !== null || body.fixed) return;
  const dof = model.body_dofadr[index] ?? -1;
  if (dof < 0) return;
  for (let axis = 0; axis < 3; axis++) {
    data.qvel[dof + axis] = twist.linear[axis] ?? 0;
    data.qvel[dof + 3 + axis] = twist.angular[axis] ?? 0;
  }
}

function jointDof(joints: readonly JointSlot[], id: string): number {
  return joints.find((joint) => joint.id === id)?.dof ?? 0;
}

function readQuaternion(data: MjData, index: number): Quaternion {
  const q = data.xquat;
  return [q[4 * index] ?? 1, q[4 * index + 1] ?? 0, q[4 * index + 2] ?? 0, q[4 * index + 3] ?? 0];
}

interface LoadContext {
  readonly joints: readonly JointSlot[];
  readonly bodies: readonly { id: string; index: number }[];
  readonly initialPosition: ReadonlyMap<string, number>;
  /** Joint velocities at the start of the previous step. */
  readonly previousVelocity: readonly number[];
  readonly timestep: number;
  /** Body kinematics for the bodies the loads read (null = none, no extra pass). */
  readonly bodyReader: BodyStateReader | null;
}

/**
 * Evaluate the force laws at the step MIDPOINT — velocities extrapolated from the last step, v(t+h/2) ≈ v + (v - v_prev)/2 — and hold them
 * for the step. A plain start-of-step evaluation is first-order accurate in h; the midpoint makes velocity-dependent loads (propeller
 * drag) second-order. Returns the current velocities (the next call's `previousVelocity`).
 */
function applyLoads(model: SimulationModel, data: MjData, context: LoadContext): { velocity: number[]; state: SimulationState } {
  const { joints, bodies, initialPosition, previousVelocity, timestep, bodyReader } = context;
  const { qpos, qvel, qfrc_applied: jointForce, xfrc_applied: bodyForce } = data;
  const velocity = joints.map((joint) => qvel[joint.dof] ?? 0);
  const midVelocity = velocity.map((v, i) => v + 0.5 * (v - (previousVelocity[i] ?? v)));
  const state: SimulationState = {
    time: data.time + 0.5 * timestep,
    jointPosition: Object.fromEntries(
      joints.map((joint, i) => [
        joint.id,
        (qpos[joint.qpos] ?? 0) - (initialPosition.get(joint.id) ?? 0) + 0.5 * timestep * (velocity[i] ?? 0),
      ]),
    ),
    jointVelocity: Object.fromEntries(joints.map((joint, i) => [joint.id, midVelocity[i] ?? 0])),
    ...(bodyReader === null ? {} : { bodies: bodyReader.midpoint(timestep) }),
  };
  const loads = model.loads(state);
  for (const joint of joints) jointForce[joint.dof] = loads.jointForces[joint.id] ?? 0;
  for (const { id, index } of bodies) {
    const force: Vec3 = loads.bodyForces[id] ?? [0, 0, 0];
    const moment: Vec3 = loads.bodyMoments?.[id] ?? [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      bodyForce[6 * index + axis] = force[axis] ?? 0;
      bodyForce[6 * index + 3 + axis] = moment[axis] ?? 0;
    }
  }
  return { velocity, state };
}

/** Load the MuJoCo WASM module (once per call) and wrap it as a `PhysicsEngine`. */
export async function createMujocoPhysics(): Promise<PhysicsEngine> {
  const { default: loadMujoco } = (await import('@mujoco/mujoco')) as unknown as { default: () => Promise<MujocoModule> };
  const mujoco = await loadMujoco();
  return {
    name: `MuJoCo ${mujoco.mj_versionString()}`,
    simulate: (model, options) => {
      const run = runSimulation(mujoco, model, options);
      for (;;) {
        const step = run.next();
        if (step.done === true) return step.value;
      }
    },
    session: (model, timestep) =>
      createSteppedSession(model, timestep, (stepped) =>
        // a session never ends and records nothing past the start state: one sample interval longer than any run
        runSimulation(mujoco, stepped, { duration: SESSION_DURATION_S, timestep, sampleInterval: SESSION_DURATION_S }),
      ),
  };
}
