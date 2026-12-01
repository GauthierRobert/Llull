/** The slice of the MuJoCo WASM bindings this adapter uses (the generated typings are `any`). Names verified against 4.0.0. */

export interface MjModel {
  readonly njnt: number;
  readonly nv: number;
  readonly jnt_qposadr: Int32Array;
  readonly jnt_dofadr: Int32Array;
  readonly body_rootid: Int32Array;
  /** First DOF of each body's joints (a free body: 3 linear, world axes, then 3 angular, body axes). */
  readonly body_dofadr: Int32Array;
  /** Actuator gain / bias parameters, 10 per actuator (intvelocity: gain [kp], bias [0, -kp, -kv]). */
  readonly actuator_gainprm: Float64Array;
  readonly actuator_biasprm: Float64Array;
  /** Dry-friction limit of each DOF (an inequality constraint row while it is above 0). */
  readonly dof_frictionloss: Float64Array;
  /** Limit reference of each joint, 2 per joint (solref: [-stiffness, -damping] in the direct form) and whether the joint's range is enforced. */
  readonly jnt_solref: Float64Array;
  /** Limit reference of each tendon, 2 per tendon (the backlash edges of a transmission), same direct form as `jnt_solref`. */
  readonly tendon_solref_lim: Float64Array;
  /** Global options: the integration step and the bit set of disabled constraint types (`DISABLE_LIMIT`, `DISABLE_FRICTIONLOSS`). */
  readonly opt: { timestep: number; disableflags: number };
  delete(): void;
}

export interface MjData {
  readonly time: number;
  readonly qpos: Float64Array;
  readonly qvel: Float64Array;
  readonly qfrc_applied: Float64Array;
  /** Generalised acceleration of the last forward pass (constraint forces included). */
  readonly qacc: Float64Array;
  /** Warm start of the constraint solver: a measurement pass must not leave its own solution in it. */
  readonly qacc_warmstart: Float64Array;
  readonly ctrl: Float64Array;
  readonly act: Float64Array;
  readonly actuator_force: Float64Array;
  readonly xfrc_applied: Float64Array;
  readonly xpos: Float64Array;
  readonly xquat: Float64Array;
  /** Spatial velocity of each body, 6 per body: [angular, linear at the subtree centre of mass of its root], world axes (after mj_comVel). */
  readonly cvel: Float64Array;
  /** World position of each joint anchor, 3 per joint. */
  readonly xanchor: Float64Array;
  /** World axis of each joint (unit vector), 3 per joint, after the last forward pass. */
  readonly xaxis: Float64Array;
  /** Generalised force of the actuators (servos) of the last forward pass. */
  readonly qfrc_actuator: Float64Array;
  /** World centre of mass of each body's subtree, 3 per body. */
  readonly subtree_com: Float64Array;
  /** Interaction force of each body with its parent after `mj_rnePostConstraint`: [torque(3), force(3)] about the root subtree COM. */
  readonly cfrc_int: Float64Array;
  /** [potential, kinetic] J of the state evaluated by the last forward pass (needs the MJCF energy flag). Potential: gravity + joint springs. */
  readonly energy: Float64Array;
  /** Length m and rate of change m/s of each tendon (point springs). */
  readonly ten_length: Float64Array;
  readonly ten_velocity: Float64Array;
  readonly nefc: number;
  readonly efc_type: Int32Array;
  readonly efc_id: Int32Array;
  readonly efc_force: Float64Array;
  readonly efc_pos: Float64Array;
  /** Constraint Jacobian, row-major nefc x nv (dense: the MJCF sets jacobian="dense"). */
  readonly efc_J: Float64Array;
  delete(): void;
}

export interface MujocoModule {
  readonly MjModel: { from_xml_string(xml: string): MjModel };
  readonly MjData: new (model: MjModel) => MjData;
  mj_name2id(model: MjModel, type: number, name: string): number;
  mj_step(model: MjModel, data: MjData): void;
  mj_forward(model: MjModel, data: MjData): void;
  /** `mj_forward` without the stages up to `skipStage` (0 none, 1 position, 2 velocity) and, with `skipSensor` 1, without the sensors. */
  mj_forwardSkip(model: MjModel, data: MjData, skipStage: number, skipSensor: number): void;
  mj_rnePostConstraint(model: MjModel, data: MjData): void;
  mj_kinematics(model: MjModel, data: MjData): void;
  mj_comPos(model: MjModel, data: MjData): void;
  mj_comVel(model: MjModel, data: MjData): void;
  mj_versionString(): string;
}

/** mjtDisableBit values. */
export const DISABLE_FRICTIONLOSS = 1 << 2;
export const DISABLE_LIMIT = 1 << 3;

/** mjtObj values. */
export const OBJECT_BODY = 1;
export const OBJECT_JOINT = 3;
export const OBJECT_TENDON = 18;
export const OBJECT_EQUALITY = 17;
/** mjtConstraint: equality rows (connect / joint equalities). */
export const CONSTRAINT_EQUALITY = 0;
/** mjtConstraint: dry friction of a DOF, joint limit, tendon limit rows. */
export const CONSTRAINT_FRICTION_DOF = 1;
export const CONSTRAINT_LIMIT_JOINT = 3;
export const CONSTRAINT_LIMIT_TENDON = 4;
