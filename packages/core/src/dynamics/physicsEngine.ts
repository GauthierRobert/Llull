/**
 * Injected rigid-body physics engine (architecture L9, like `GeometryKernel`). Interface only: no WASM, no async. `simulate_motion` reads
 * it from `ctx.physics` and no-ops when it is null; the composition root installs it (`@physics-mujoco`).
 *
 * The boundary is an engine-neutral multibody model in SI units with mass properties already computed; force laws (engines, propellers)
 * stay in core as the `loads` callback, so every engine integrates the same physics.
 */

import type { Quaternion, Vec3 } from '../model/vectors';
import type { InertiaTensor } from '../geometry/massProperties';

export interface SimulationJoint {
  readonly id: string;
  readonly kind: 'revolute' | 'prismatic';
  /** World point on the axis, m. */
  readonly anchor: Vec3;
  /** Unit vector, world. */
  readonly axis: Vec3;
  readonly damping: number;
  readonly friction: number;
  /** N·m/rad or N/m; 0 / absent = no spring. */
  readonly stiffness?: number;
  /** Joint coordinate (rad or m, from the start pose) where the spring is relaxed. */
  readonly springReference?: number;
  readonly initialVelocity: number;
  /** kg·m² (or kg) of extra inertia on the joint coordinate that belongs to no body (a motor rotor seen through its gearhead); absent = none. */
  readonly armature?: number;
}

/**
 * One rigid body; its frame sits at its centre of mass with world-aligned axes at t = 0.
 * @invariant bodies are ordered parent before child
 */
export interface SimulationBody {
  readonly id: string;
  /** Body this one hangs from; null = the world. */
  readonly parentId: string | null;
  /** kg. */
  readonly mass: number;
  /** World, m. */
  readonly centerOfMass: Vec3;
  /** kg·m² about the centre of mass, world axes. */
  readonly inertia: InertiaTensor;
  /** Connection to the parent; null = welded to it when `fixed`, else a free 6-DOF body. */
  readonly joint: SimulationJoint | null;
  readonly fixed: boolean;
  /**
   * Free bodies only (no joint, not fixed): velocity of the centre of mass (m/s) and angular velocity (rad/s) at t = 0, world axes; absent =
   * at rest. Ignored on a jointed or fixed body.
   */
  readonly initialTwist?: { readonly linear: Vec3; readonly angular: Vec3 };
}

/**
 * A kinematic coupling between two joints (PHY-23 TR-DRV-03): q_b = ratio · q_a, as a constraint (both inertias interact). `a` is the INPUT
 * (driver) joint: the power the coupling loses is a friction level on it, scheduled every step from the force the coupling transmits.
 * - Forward (the input drives: the coupling force opposes the input velocity, or at rest the applied input torque exceeds the coupling's):
 *   level = |T_c| (1 - η_f) / η_f, T_c the ideal coupling torque on the input joint.
 * - Back-drive (the driven side drives the input): level = |T_c| (1 - η_b); η_b <= 0 therefore holds the joint (self-locking).
 * - With `backlash` the coupling is free inside a gap of total width `gap` (driven units) and transmits through a one-sided spring-damper
 *   of stiffness K / damping B at each edge; it then carries force only while a gap edge is engaged.
 * @invariant the coupling has no loss and no gap when `efficiency` and `backlash` are absent
 */
export interface TransmissionCoupling {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  /** q_b per q_a (rad/rad, or m/rad for a screw or rack). */
  readonly ratio: number;
  readonly efficiency?: { readonly forward: number; readonly backward: number };
  readonly backlash?: {
    /** Total gap in the driven joint's units (rad or m). */
    readonly gap: number;
    /** N·m/rad or N/m at the driven joint. */
    readonly stiffness: number;
    /** N·m·s/rad or N·s/m at the driven joint. */
    readonly damping: number;
    /** kg·m² or kg at the driven joint: the engine divides K and B by it where its constraint law is an acceleration law. */
    readonly effectiveInertia: number;
    /**
     * `fixed` (absent): K / I and B / I use `effectiveInertia` for the whole run. `per_step`: the two gap edges are per-step stops (see
     * `JointPhysicsBlock.limits[].inertiaMode`) on the coordinate L = ratio · q_a − q_b: at the start of each physics step in which an edge is within reach
     * the engine measures I = 1 / (e Mc⁻¹ eᵀ), e = (ratio, −1) on (q_a, q_b), with the stops and the dry friction excluded, and applies K / I and B / sqrt(effectiveInertia · I)
     * (floored at `100 · stiffness · dt²`). `effectiveInertia` is the start-pose value and the fallback of a failed measurement.
     */
    readonly inertiaMode?: 'fixed' | 'per_step';
  };
}

/** What the engine observed in the last forward pass of the step about one friction joint (see `JointPhysicsBlock`). */
export interface FrictionObservation {
  /** Radial load N on the joint (reaction force perpendicular to the axis); zero unless `needsLoad`. */
  readonly radialLoad: Float64Array;
  /** Bending moment N·m on the joint (reaction moment perpendicular to the axis); zero unless `needsLoad`. */
  readonly bendingMoment: Float64Array;
  /** 1 when the friction constraint of the joint was at its limit (it is slipping or about to), else 0. */
  readonly saturated: Uint8Array;
}

/**
 * Joint physics (PHY-23 TR-DRV-02, 15-17): state-dependent friction levels and end stops. The engine owns the friction constraint (dry friction
 * as a box on the constraint force, holding a joint at rest exactly); this block only decides the level before every step.
 * @invariant `frictionLevel` is pure and total (finite output for finite input, never NaN at zero speed)
 */
export interface JointPhysicsBlock {
  /** Joints `frictionLevel` is indexed by. */
  readonly frictionJoints: readonly string[];
  /**
   * Per friction joint: true = Karnopp dead band. While the joint is at rest and its friction constraint is inside its limit, the engine sets
   * its velocity to zero after the step, which removes the creep of a soft friction row (a held load leaks about 1e-4 · Δt · its free acceleration).
   * The plugin switches it off (false) for joints a transmission, a loop or a servo / drive touches, and reports it (DRV_STICTION_NOT_LATCHED).
   */
  readonly restLatch: readonly boolean[];
  /** True when a level reads `radialLoad` / `bendingMoment` (the engine then reads the joint reactions every step). */
  readonly needsLoad: boolean;
  /** Level N·m or N of each friction joint for the step, from the start-of-step state and the observation of the last forward pass. */
  frictionLevel(state: SimulationState, observed: FrictionObservation): Float64Array;
  /**
   * End stops: a one-sided spring-damper at each of `min`, `max` (joint coordinate from the start pose). The stop acts at acceleration level
   * (stiffness / damping divided by `effectiveInertia`): inside it the joint obeys d̈ = −(K d + B ḋ) / I_eff whatever else loads it (MuJoCo, solimplimit
   * 0.9999, keeps 1e-4 of the free acceleration), so the penetration is dynamic only, never a static load / K.
   */
  readonly limits: readonly {
    readonly joint: string;
    readonly min: number;
    readonly max: number;
    readonly stiffness: number;
    readonly damping: number;
    /** kg·m² or kg of the joint coordinate (see `TransmissionCoupling.backlash.effectiveInertia`); with `inertiaMode: 'per_step'` the value at the start pose. */
    readonly effectiveInertia: number;
    /**
     * `fixed` (absent): K / I and B / I use `effectiveInertia` for the whole run. `per_step`: at the start of every physics step the engine measures
     * the constrained effective inertia of the stopped coordinate at the start-of-step state, I = 1 / (e Mc⁻¹ eᵀ) (Mc⁻¹ = inverse mass matrix projected on
     * the loops / couplings, stops and friction excluded). The damping RATIO stays the one `damping` has at `effectiveInertia` (ζ = damping / (2 sqrt(stiffness ·
     * effectiveInertia))), so over that step the acceleration-level law uses K / I and 2 ζ sqrt(K / I) (= damping / sqrt(effectiveInertia · I)): the stop keeps
     * ωn = sqrt(K / I) and ζ of the configuration it is in. `effectiveInertia` stays the fallback of a step whose measurement fails.
     * The measured I is floored at `100 · stiffness · dt²` (wn · dt <= 0.1; `DRV_STEP_TOO_COARSE` is checked on the locked inertia, the larger one). A step in which no per-step stop
     * is within reach of engaging may skip the measurement (the stop cannot act, results are identical). Both engines freeze the value over the step.
     */
    readonly inertiaMode?: 'fixed' | 'per_step';
  }[];
}

/**
 * Speed governor on a joint, integrated by the engine itself: a servo on the joint position chasing a set-point that advances at
 * `targetVelocity`, force = clamp(stiffness · (setpoint − q) − damping · v, ±maxForce). Zero steady speed error below maxForce.
 *
 * Gain scheduling (an engine must match the behaviour; bit-identical hashes across engines are NOT expected, the soft-constraint
 * compliance is engine-specific). With `naturalFrequency` wn the engine measures, once per step at the start-of-step state with that
 * step's loads already applied, the constrained effective inertia I_eff of the joint coordinate, and holds
 * stiffness = I_eff · wn², damping = 2 · I_eff · wn through all the integrator stages of the step, so the servo pole stays at wn · dt in
 * every configuration (loops, gears, free joints below the joint and a moving parent included: no static inertia can be right, it is off by
 * factors of 10 either way and an explicit integrator diverges or the servo is far too soft).
 * - Measurement: finite difference of the coordinate's acceleration for a unit generalised force on it, constraint forces and their
 *   regularisation included: I_eff = 1 / (a(F + 1) − a(F)).
 * - Dry friction is excluded (a stuck joint reads as an inertia up to 10^4 times the true one), and the measured value is capped at 10 times
 *   the static inertia stiffness / wn² as a guard against any other switching row.
 * - A response that is not positive and finite keeps the previous gains.
 * - The set-point starts at q + damping · v / stiffness of the start state (= q + 2 v / wn when scheduled).
 * `stiffness` and `damping` are the fallback gains: the ones of an engine that does not schedule (no `naturalFrequency`) and the ones in
 * force until a response can be measured.
 * Anti-windup: when `targetVelocity` is not 0, after every step the set-point is limited to q + damping · v / stiffness ± maxForce /
 * stiffness (the gains in force), the window in which the unclamped force stays within ±maxForce. The angle lost while saturated is NOT
 * caught up afterwards (the servo governs speed, so a saturated spin-up does not overshoot the target). A hold (`targetVelocity` 0) is
 * exempt: its set-point is the position to return to, and a hold that cannot keep it stays pinned at maxForce.
 */
export interface SimulationServo {
  readonly id: string;
  readonly joint: string;
  /** rad/s or m/s. */
  readonly targetVelocity: number;
  /** N·m/rad or N/m: fallback gain (see above). */
  readonly stiffness: number;
  /** N·m·s/rad or N·s/m: fallback gain (see above). */
  readonly damping: number;
  /** rad/s: undamped natural frequency of the governor (critical damping); the engine schedules the gains to hold it. */
  readonly naturalFrequency?: number;
  readonly maxForce: number;
}

/**
 * Pose and twist of one body (TR-FLT-01), world axes, SI. The body frame sits at the centre of mass with world-aligned axes at t = 0, so a
 * vector fixed in the body at the modelled pose (a rotor axis, a hub offset) is `orientation` applied to it in the world at any time.
 */
export interface BodyKinematics {
  /** Centre of mass, world, m. */
  readonly position: Vec3;
  /** Rotation from the t = 0 orientation (body axes = world axes at t = 0). */
  readonly orientation: Quaternion;
  /** Velocity of the centre of mass, world, m/s. */
  readonly linearVelocity: Vec3;
  /** Angular velocity, world, rad/s. */
  readonly angularVelocity: Vec3;
}

export interface SimulationState {
  readonly time: number;
  readonly jointPosition: Readonly<Record<string, number>>;
  readonly jointVelocity: Readonly<Record<string, number>>;
  /**
   * Per body listed in `SimulationModel.bodyStates`, its kinematics at the same instant as the joint state (the step midpoint inside the
   * engine); absent when the model lists none.
   */
  readonly bodies?: Readonly<Record<string, BodyKinematics>>;
}

/** A force at a body's centre of mass produced by an actuator, world axes, N. */
interface BodyForce {
  readonly body: string;
  readonly force: Vec3;
}

/** A moment about a body's centre of mass produced by an actuator, world axes, N·m. */
interface BodyMoment {
  readonly body: string;
  readonly moment: Vec3;
}

export type LedgerKind =
  | 'electrical_input'
  | 'copper'
  | 'magnetic'
  | 'iron'
  | 'rotor'
  | 'transmission_loss'
  | 'regeneration'
  | 'hydraulic_input'
  | 'orifice_loss'
  | 'fluid_compression';

/**
 * Actuators with internal state (PHY-23 TR-DRV-01): electrical current, controller integrators, held commands. The engine calls `advance` exactly
 * once per physics step with the same midpoint state it gives `loads`, applies the returned forces for the whole step, and stores the new `aux`.
 * @invariant `advance` is deterministic and pure (no closure state); `aux` is the whole state, `aux0` its value at t = 0
 * @invariant jointForces[k] acts on joint `joints[k]`; ledger[k] is the energy (J) of `ledgerLayout[k]` over this step
 */
export interface ActuatorBlock {
  readonly size: number;
  readonly aux0: Float64Array;
  /** Joint ids the returned `jointForces` are indexed by. */
  readonly joints: readonly string[];
  advance(
    state: SimulationState,
    aux: Float64Array,
    dt: number,
  ): {
    readonly aux: Float64Array;
    readonly jointForces: Float64Array;
    readonly bodyForces: readonly BodyForce[];
    /** Moments about the bodies' centres of mass (a rotor's thrust off the centre of mass, its reaction torque); absent = none. */
    readonly bodyMoments?: readonly BodyMoment[];
    readonly ledger: Float64Array;
  };
  readonly ledgerLayout: readonly { readonly element: string; readonly kind: LedgerKind }[];
}

export interface AppliedLoads {
  /** Generalised force along each joint: N·m (revolute) or N (prismatic). */
  readonly jointForces: Readonly<Record<string, number>>;
  /** World force at each body's centre of mass, N. */
  readonly bodyForces: Readonly<Record<string, Vec3>>;
  /** World moment on each body about its centre of mass, N·m; absent = none. A force law acting off the centre of mass adds r × F here. */
  readonly bodyMoments?: Readonly<Record<string, Vec3>>;
}

/**
 * A joint that closes a kinematic loop: a constraint between two bodies, not a coordinate. A revolute loop pins two points on its axis;
 * a spherical loop pins one point. `bodyA` is the joint parent ('world' allowed), `bodyB` the child.
 */
export interface SimulationLoop {
  /** The DynamicJoint id that closes the loop. */
  readonly id: string;
  readonly kind: 'revolute' | 'spherical';
  readonly bodyA: string;
  readonly bodyB: string;
  /** World, m. */
  readonly anchor: Vec3;
  /** Unit vector, world. */
  readonly axis: Vec3;
  /** m: the two pins of a revolute loop sit at anchor ± axis · halfSpan (half the shorter body's extent along the axis, >= 5 mm). */
  readonly halfSpan: number;
}

/**
 * Linear spring-damper between two points, each fixed on a body (`'world'` allowed). Force along the line of the points,
 * F = stiffness · (length - freeLength) + damping · d(length)/dt, positive = pulling together.
 */
export interface SimulationSpring {
  readonly id: string;
  readonly bodyA: string;
  readonly bodyB: string;
  /** World points at t = 0, m. */
  readonly pointA: Vec3;
  readonly pointB: Vec3;
  /** N/m. */
  readonly stiffness: number;
  /** N·s/m. */
  readonly damping: number;
  /** m. */
  readonly freeLength: number;
}

/** Engine-neutral solver settings. */
interface SimulationSolver {
  readonly integrator: 'rk4' | 'implicitfast';
  /** s: reference time constant of the loop constraints. */
  readonly loopTimeConstant: number;
  /** Loop constraint impedance in (0, 0.9999]. */
  readonly loopImpedance: number;
}

/**
 * An infinite plane the free bodies (no joint, not fixed) rest on, touching it at their centre of mass: a unilateral normal contact plus Coulomb
 * friction (one coefficient, static = kinetic, on the support force; an elliptic cone, so the limit is the same in every tangential direction).
 * The contact never pulls and is not rigid: its approach is a critically damped soft constraint of time constant `timeConstantS` (no rebound).
 * Jointed and welded bodies do not touch it. An engine that does not model it refuses a model that has one, by name.
 * @invariant a body at rest on a flat plane under gravity alone stays at rest (no bounce); a slide decelerates at friction · g (MuJoCo: exponential below ~0.5 m/s, a 1 m/s stop +9 %; a sliding body hops tens of micrometres at 1-5 m/s, and a held one creeps about 16 µm/s on a slope below the friction angle)
 */
export interface SimulationGround {
  /** A point of the plane, world m. */
  readonly point: Vec3;
  /** Unit normal, pointing away from the ground (up). */
  readonly normal: Vec3;
  /** Coulomb coefficient, >= 0. */
  readonly friction: number;
  /** s: time constant of the contact (MuJoCo solref, damping ratio 1); at least 2 timesteps. Absent = 0.02. */
  readonly timeConstantS?: number;
}

export interface SimulationModel {
  readonly gravity: Vec3;
  readonly bodies: readonly SimulationBody[];
  /** Kinematic couplings between joints (gears, belts, screws, racks); empty = none. */
  readonly transmissions: readonly TransmissionCoupling[];
  readonly loops: readonly SimulationLoop[];
  readonly solver: SimulationSolver;
  readonly servos: readonly SimulationServo[];
  /** Ground plane for the free bodies; absent = no contact. */
  readonly ground?: SimulationGround;
  /** Point springs; absent = none. */
  readonly springs?: readonly SimulationSpring[];
  /** Actuators with state (datasheet motors and their controllers); absent = none. */
  readonly actuators?: ActuatorBlock;
  /** Friction models and end stops (PHY-23); absent = joints keep their constant `friction`. */
  readonly jointPhysics?: JointPhysicsBlock;
  /** Force laws, evaluated by the engine at every step (at the step midpoint) from the state. Must be pure. */
  readonly loads: (state: SimulationState) => AppliedLoads;
  /**
   * Bodies whose kinematics `loads` and `actuators` read (`SimulationState.bodies`) and the trace records (`SimulationTrace.bodyVelocity`);
   * absent / empty = none, and the engine then does no extra work (the run is bit-identical to one without the field).
   */
  readonly bodyStates?: readonly string[];
}

export interface SimulationOptions {
  /** s. */
  readonly duration: number;
  /** Integration step, s. */
  readonly timestep: number;
  /** Interval between recorded samples, s (>= timestep). */
  readonly sampleInterval: number;
  /** Record joint reactions and loop forces at every sample (costs one extra pass per sample). Default false. */
  readonly reactions?: boolean;
  /** Record kinetic and potential energy at every sample. Default false. */
  readonly energy?: boolean;
}

/** Largest magnitude seen, and when. */
export interface StepPeak {
  readonly value: number;
  readonly timeS: number;
}

/** Sampled motion; every series has one value per entry of `times`. */
export interface SimulationTrace {
  readonly times: number[];
  readonly jointPosition: Record<string, number[]>;
  readonly jointVelocity: Record<string, number[]>;
  /** Centre of mass, world, m. */
  readonly bodyPosition: Record<string, Vec3[]>;
  /** Rotation from the t = 0 orientation. */
  readonly bodyOrientation: Record<string, Quaternion[]>;
  /** Per body of `model.bodyStates`: velocity of the centre of mass (m/s) and angular velocity (rad/s), world, per sample. */
  readonly bodyVelocity?: Record<string, { linear: Vec3[]; angular: Vec3[] }>;
  /** Force each servo applied: N·m or N. */
  readonly servoForce: Record<string, number[]>;
  /** Force the constraint of each loop exerts on its `bodyB`, world axes, N, per sample (needs `options.reactions`). */
  readonly loopForce?: Record<string, Vec3[]>;
  /**
   * Per tree joint (keyed by joint id): force and moment the tree parent exerts on the body carried by the joint, at the joint anchor,
   * world axes, N and N·m, per sample (needs `options.reactions`). Omitted by engines that cannot report reactions.
   */
  readonly jointReaction?: Record<string, { force: Vec3[]; moment: Vec3[] }>;
  /**
   * Largest |force| (N) and |moment| (N·m, tree joints only) of every loop / tree joint, read between the recorded samples too (every
   * integration step, or at least 50 times per sample interval when samples are further apart; needs `options.reactions`; omitted by
   * engines that cannot). Sampling can miss a sharp peak; this resolves it.
   */
  readonly reactionPeaks?: Record<string, { force: StepPeak; moment: StepPeak | null }>;
  /**
   * Per sample, J (needs `options.energy`; omitted by engines that cannot): kinetic energy and potential energy (gravity + joint springs),
   * the potential referenced to the start pose (zero at the first sample); `appliedWork`: cumulative work J of the applied loads and
   * servos on the joints (motors, gas pressure, propeller drag, speed governors; zero at the first sample), when the engine reports it.
   */
  readonly energy?: { readonly kinetic: number[]; readonly potential: number[]; readonly appliedWork?: number[] };
  /** Per point spring (needs `options.energy`): length m, rate of change m/s and force N (positive = pulling together), per sample. */
  readonly springs?: Record<string, { length: number[]; velocity: number[]; force: number[] }>;
  /** Per aux slot of `model.actuators`, the value at every sample (the last step's outputs for the slots that hold them). */
  readonly aux?: number[][];
  /** Cumulative energy J of every `ledgerLayout` entry at every sample (zero at the first). */
  readonly ledger?: number[][];
  /** Cumulative work J of the actuator joint forces on the joints (needs `options.energy`), part of `energy.appliedWork`. */
  readonly actuatorWork?: number[];
  /**
   * Heat J of every `dissipation` entry at every sample, cumulative (needs `options.energy`, present when the model has transmissions, joint physics or
   * stops): friction of joint physics (kind 'friction'), power a transmission lost (kind 'transmission_loss'), what an end stop or a backlash edge
   * absorbed (kind 'stop': minus the work of its force, minus the spring energy still stored).
   */
  readonly heat?: {
    readonly layout: readonly { readonly element: string; readonly kind: 'friction' | 'transmission_loss' | 'stop' }[];
    readonly joules: number[][];
  };
  /** Per joint with an end stop (needs `options.energy`): largest penetration (rad or m) and largest stop force (N·m or N) of the run. */
  readonly stops?: Record<string, { readonly peakPenetration: number; readonly peakForce: number }>;
  /**
   * Per joint with a `per_step` end stop, or per transmission (its id) with a `per_step` backlash: physics steps whose inertia was measured (a stop out of reach of the step is not measured), steps where the
   * measured inertia was raised to the floor `100 · stiffness · dt²` (wn · dt <= 0.1), the smallest and largest inertia applied and the largest wn · dt = sqrt(K / I) dt.
   * Keys share one namespace with `stops`: a joint id equal to a transmission id would merge their statistics (the commands keep ids unique and load validation rejects a transmission id that repeats another dynamics id).
   */
  readonly stopInertia?: Record<
    string,
    {
      readonly steps: number;
      readonly clampedSteps: number;
      readonly minInertia: number;
      readonly maxInertia: number;
      readonly maxOmegaDt: number;
    }
  >;
  /** m: largest loop-constraint violation over every integration step (present when the model has loops). */
  readonly loopResidual?: number;
}

/**
 * What an engine throws when the state stops being finite (NaN or infinite velocities): callers tell a divergence from a rejected model by
 * the class, never by the message text.
 */
export class SimulationDivergedError extends Error {
  /** Simulated time of the first non-finite state, s. */
  readonly timeS: number;
  constructor(timeS: number) {
    super(`simulation diverged at t = ${timeS.toFixed(4)} s.`);
    this.name = 'SimulationDivergedError';
    this.timeS = timeS;
  }
}

/**
 * What the caller applies to the model for the physics steps of one `PhysicsSession.advance`, added to what `model.loads` returns at every
 * step (ids not in the model are refused by name; absent = none).
 */
interface SessionInputs {
  /** N·m or N along joint ids. */
  readonly jointForces?: Readonly<Record<string, number>>;
  /** World force at body centres of mass, N. */
  readonly bodyForces?: Readonly<Record<string, Vec3>>;
  /** World moment about body centres of mass, N·m. */
  readonly bodyMoments?: Readonly<Record<string, Vec3>>;
}

/**
 * A model kept alive between calls: the engine state of `simulate` advanced a few steps at a time under per-call inputs (SITL lock-step).
 * @invariant `advance` over N steps with constant inputs equals `simulate` over the same N steps bit for bit (inputs added to `model.loads`); for an engine that chunks `simulate` by sample interval (the reference engine) this holds against `simulate` with `sampleInterval` = `timestep`, or for models that already step singly
 * @invariant the caller must `dispose`: an undisposed session keeps the engine's memory (MuJoCo model and data) alive
 * @invariant `dispose` is idempotent; every other call after it, or after a divergence, throws a PhysicsSessionError
 */
export interface PhysicsSession {
  /** Integrate `durationS` seconds: a whole number of the session timestep (|durationS - n · timestep| <= 1e-9 · timestep), n >= 1. The inputs are held for all n steps. */
  advance(durationS: number, inputs?: SessionInputs): void;
  /** State now (time since the session started, joint coordinates from the start pose, body kinematics for `model.bodyStates`). */
  state(): SimulationState;
  dispose(): void;
}

/** Why a session call was refused: `code` tells a bad input from a spent session, never the message text. */
export class PhysicsSessionError extends Error {
  constructor(
    readonly code: 'INPUT_NOT_FINITE' | 'INPUT_UNKNOWN_ID' | 'STEP_NOT_MULTIPLE' | 'SESSION_DISPOSED' | 'SESSION_FAILED',
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'PhysicsSessionError';
  }
}

export interface PhysicsEngine {
  /** Engine name and version, reported with every result (e.g. "MuJoCo 4.0.0"). */
  readonly name: string;
  /** Deterministic: the same model and options give the same trace. Throws on a model the engine rejects. */
  simulate(model: SimulationModel, options: SimulationOptions): SimulationTrace;
  /** A session of `model` stepping at `timestep` s (same physics as `simulate`); absent = the engine cannot be stepped. */
  session?(model: SimulationModel, timestep: number): PhysicsSession;
}

/** The first problem of `inputs` against `model` (a non-finite number or an unknown id, named), or null. */
function inputsProblem(model: SimulationModel, inputs: SessionInputs): PhysicsSessionError | null {
  const bodies = new Set(model.bodies.map((body) => body.id));
  const joints = new Set(model.bodies.flatMap((body) => (body.joint === null ? [] : [body.joint.id])));
  const tables: [string, Readonly<Record<string, number | Vec3>> | undefined, Set<string>][] = [
    ['jointForces', inputs.jointForces, joints],
    ['bodyForces', inputs.bodyForces, bodies],
    ['bodyMoments', inputs.bodyMoments, bodies],
  ];
  for (const [table, values, ids] of tables)
    for (const [id, value] of Object.entries(values ?? {})) {
      if (!ids.has(id))
        return new PhysicsSessionError(
          'INPUT_UNKNOWN_ID',
          `${table} names '${id}', which is not a ${table === 'jointForces' ? 'joint' : 'body'} of the model`,
        );
      const numbers = typeof value === 'number' ? [value] : value;
      if (!numbers.every(Number.isFinite)) return new PhysicsSessionError('INPUT_NOT_FINITE', `${table}['${id}'] is not finite`);
    }
  return null;
}

/** `model` with `inputs()` added to its loads (the base loads returned untouched while the inputs are empty, so a session stays bit-identical to `simulate`). */
function withInputs(model: SimulationModel, inputs: () => SessionInputs): SimulationModel {
  const add = (a: Vec3 | undefined, b: Vec3): Vec3 => (a === undefined ? b : [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
  return {
    ...model,
    loads: (state) => {
      const base = model.loads(state);
      const held = inputs();
      if (held.jointForces === undefined && held.bodyForces === undefined && held.bodyMoments === undefined) return base;
      const jointForces = { ...base.jointForces };
      for (const [id, force] of Object.entries(held.jointForces ?? {})) jointForces[id] = (jointForces[id] ?? 0) + force;
      const bodyForces = { ...base.bodyForces };
      for (const [id, force] of Object.entries(held.bodyForces ?? {})) bodyForces[id] = add(bodyForces[id], force);
      const bodyMoments = { ...base.bodyMoments };
      for (const [id, moment] of Object.entries(held.bodyMoments ?? {})) bodyMoments[id] = add(bodyMoments[id], moment);
      return { jointForces, bodyForces, bodyMoments };
    },
  };
}

/**
 * A session over an engine's step generator: `run(model)` is the engine's `simulate` loop as a generator that, after set-up and after every
 * physics step, yields a reader of the current state (its `finally` frees the engine's memory when the session closes it).
 */
export function createSteppedSession(
  model: SimulationModel,
  timestep: number,
  run: (model: SimulationModel) => Generator<() => SimulationState, unknown, undefined>,
): PhysicsSession {
  let held: SessionInputs = {};
  const generator = run(withInputs(model, () => held));
  const first = generator.next();
  if (first.done === true) throw new PhysicsSessionError('SESSION_FAILED', 'the engine ended before the first state');
  let read = first.value;
  let spent: 'disposed' | 'failed' | null = null;
  const live = (): void => {
    if (spent !== null)
      throw new PhysicsSessionError(spent === 'disposed' ? 'SESSION_DISPOSED' : 'SESSION_FAILED', `the physics session is ${spent}`);
  };
  return {
    advance(durationS, inputs = {}) {
      live();
      const steps = Math.round(durationS / timestep);
      if (!(steps >= 1) || !(Math.abs(durationS - steps * timestep) <= 1e-9 * timestep))
        throw new PhysicsSessionError('STEP_NOT_MULTIPLE', `advance ${durationS} s is not a whole number of ${timestep} s steps`);
      const problem = inputsProblem(model, inputs);
      if (problem !== null) throw problem;
      held = inputs;
      try {
        for (let i = 0; i < steps; i++) {
          const next = generator.next();
          if (next.done === true) throw new PhysicsSessionError('SESSION_FAILED', 'the engine ended its run');
          read = next.value;
        }
      } catch (error) {
        spent = 'failed';
        generator.return(undefined);
        throw error;
      }
    },
    state() {
      live();
      return read();
    },
    dispose() {
      if (spent === 'disposed') return;
      spent = 'disposed';
      generator.return(undefined);
    },
  };
}

let installed: PhysicsEngine | null = null;

/** Install (or with null, remove) the process physics engine. Composition roots only. */
export function setPhysicsEngine(engine: PhysicsEngine | null): void {
  installed = engine;
}

/** The installed physics engine, or null (headless before install, tests without one). */
export function getPhysicsEngine(): PhysicsEngine | null {
  return installed;
}

let installedReference: PhysicsEngine | null = null;

/** Install (or with null, remove) the independent reference engine of the motion cross-check (`check_motion_truth` engines ["reference"]). Composition roots only. */
export function setReferencePhysicsEngine(engine: PhysicsEngine | null): void {
  installedReference = engine;
}

/** The installed reference engine, or null (the cross-check then reports NATIVE_TOOL_MISSING). */
export function getReferencePhysicsEngine(): PhysicsEngine | null {
  return installedReference;
}

/** Input speed (rad/s or m/s) below which the direction of power flow is read from the applied force instead of the velocity. */
export const REST_SPEED = 1e-4;

/**
 * `torque` is the force the coupling puts on the input joint (the previous solve's multiplier times the row coefficient), `applied` the force
 * the loads, held actuators and servos put on it.
 * Forward (the coupling opposes the motion; at rest the applied force opposes the coupling and exceeds it): level = |T| (1 − ηf) / ηf.
 * Back-driven: level = |T| (1 − ηb), so ηb ≤ 0 holds the joint.
 */
export function transmissionLossLevel(
  efficiency: { readonly forward: number; readonly backward: number },
  torque: number,
  velocity: number,
  applied: number,
): number {
  const forward = Math.abs(velocity) > REST_SPEED ? torque * velocity < 0 : applied * torque < 0 && Math.abs(applied) > Math.abs(torque);
  return Math.abs(torque) * (forward ? (1 - efficiency.forward) / efficiency.forward : 1 - efficiency.backward);
}
