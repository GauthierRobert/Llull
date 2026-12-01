/**
 * Per-step inertia of the end stops (`limits[].inertiaMode === 'per_step'`). A joint limit is a direct-form soft row (solref = −K / I, −B / I,
 * acceleration level), so its natural frequency and damping ratio hold only at the inertia I it was written for. At the start of every step the
 * constrained effective inertia of the stopped DOF is measured at the start-of-step state, I = 1 / (qacc[dof](F + 1) − qacc[dof](F)) with the limits
 * and the dry friction switched off for the two passes (an engaged limit or a stuck DOF would read as an inertia up to 10^4 times the true one), and
 * `jnt_solref` is rewritten with K / I and B / sqrt(I0 · I) (the damping ratio of the start pose, I0 = `effectiveInertia`) for the whole step. A measurement that fails keeps the previous solref.
 */

import type { SimulationModel } from '@core/dynamics/physicsEngine';
import { type MjData, type MjModel, type MujocoModule, OBJECT_JOINT } from './bindings';

/** `mjSTAGE_VEL`: see `servoSchedule.ts`. */
const STAGE_VELOCITY = 2;

export interface StopSchedule {
  /** Re-measure and rewrite the limit solref of every per-step stop at the current state of `data` (the loads of the coming step already applied). */
  update(): void;
}

/** The schedule of the per-step limits of `model` (`update` is a no-op when it has none); a limit whose joint the MJCF does not have is left at its start-pose solref. */
export function createStopSchedule(mujoco: MujocoModule, mjModel: MjModel, data: MjData, model: SimulationModel): StopSchedule {
  const stops = (model.jointPhysics?.limits ?? []).flatMap((limit) => {
    const index = limit.inertiaMode === 'per_step' ? mujoco.mj_name2id(mjModel, OBJECT_JOINT, limit.joint) : -1;
    return index < 0 ? [] : [{ limit, index, dof: mjModel.jnt_dofadr[index] ?? 0 }];
  });
  const update = (): void => {
    if (stops.length === 0) return;
    const frictionloss = mjModel.dof_frictionloss;
    const restoreFriction = Float64Array.from(frictionloss);
    const restoreLimited = Uint8Array.from(mjModel.jnt_limited);
    frictionloss.fill(0);
    mjModel.jnt_limited.fill(0);
    mujoco.mj_forward(mjModel, data);
    const rest = stops.map((stop) => data.qacc[stop.dof] ?? 0);
    stops.forEach((stop, i) => {
      const held = data.qfrc_applied[stop.dof] ?? 0;
      data.qfrc_applied[stop.dof] = held + 1;
      mujoco.mj_forwardSkip(mjModel, data, STAGE_VELOCITY, 1);
      data.qfrc_applied[stop.dof] = held;
      const response = (data.qacc[stop.dof] ?? 0) - (rest[i] ?? 0);
      if (!(response > 0) || !Number.isFinite(response)) return;
      mjModel.jnt_solref[2 * stop.index] = -stop.limit.stiffness * response;
      mjModel.jnt_solref[2 * stop.index + 1] = -stop.limit.damping * Math.sqrt(response / stop.limit.effectiveInertia);
    });
    frictionloss.set(restoreFriction);
    mjModel.jnt_limited.set(restoreLimited);
  };
  return { update };
}
