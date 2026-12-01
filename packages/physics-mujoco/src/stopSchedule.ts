/**
 * Per-step inertia of the end stops (`limits[].inertiaMode === 'per_step'`). A joint limit is a direct-form soft row (solref = −K / I, −B / I,
 * acceleration level), so its natural frequency and damping ratio hold only at the inertia I it was written for. At the start of a step in which a
 * per-step stop is within reach of engaging, the constrained effective inertia of each stopped DOF is measured at the start-of-step state,
 * I = 1 / (qacc[dof](F + 1) − qacc[dof](F)): one `mj_forward` plus one acceleration-stage pass per stop (1 + N passes), with every limit row (joint and tendon
 * limits) and the dry friction disabled through `opt.disableflags` for the passes (an engaged limit or a stuck DOF would read as an inertia up to 10^4
 * times the true one; the reference engine leaves the same rows out), and the warm start restored. I is floored at `100 K dt²` (wn · dt <= 0.1), and
 * `jnt_solref` is rewritten with K / I and B0 / sqrt(I0 I) (the damping ratio of the start pose, I0 = `effectiveInertia`) for the whole step. A measurement that
 * fails keeps the previous solref; a stop out of reach keeps it too (it cannot engage within the step).
 */

import type { SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { DISABLE_FRICTIONLOSS, DISABLE_LIMIT, type MjData, type MjModel, type MujocoModule, OBJECT_JOINT } from './bindings';

/** `mjSTAGE_VEL`: see `servoSchedule.ts`. */
const STAGE_VELOCITY = 2;
/** A stop is in reach when it could be this close (rad or m) to engaging at the end of the step. */
const REACH_BAND = 1e-3;

export interface StopSchedule {
  /** Re-measure and rewrite the limit solref of every per-step stop in reach, at the current state of `data` (the loads of the coming step already applied). */
  update(): void;
  /** Per joint: steps measured, steps floored, smallest inertia applied, largest wn · dt (absent when the model has no per-step stop). */
  stats(): SimulationTrace['stopInertia'];
}

/** The schedule of the per-step limits of `model` (`update` is a no-op when it has none); a limit whose joint the MJCF does not have keeps its start-pose solref. */
export function createStopSchedule(mujoco: MujocoModule, mjModel: MjModel, data: MjData, model: SimulationModel): StopSchedule {
  const stops = (model.jointPhysics?.limits ?? []).flatMap((limit) => {
    const index = limit.inertiaMode === 'per_step' ? mujoco.mj_name2id(mjModel, OBJECT_JOINT, limit.joint) : -1;
    return index < 0 ? [] : [{ limit, index, dof: mjModel.jnt_dofadr[index] ?? 0, qpos: mjModel.jnt_qposadr[index] ?? 0 }];
  });
  const timestep = mjModel.opt.timestep;
  const stats: Record<string, { steps: number; clampedSteps: number; minInertia: number; maxInertia: number; maxOmegaDt: number }> = {};
  const inReach = (stop: (typeof stops)[number]): boolean => {
    const position = data.qpos[stop.qpos] ?? 0;
    const reach = Math.abs(data.qvel[stop.dof] ?? 0) * timestep + Math.abs(data.qacc[stop.dof] ?? 0) * timestep * timestep + REACH_BAND;
    return position - stop.limit.max + reach > 0 || stop.limit.min - position + reach > 0;
  };
  const update = (): void => {
    const active = stops.filter(inReach);
    if (active.length === 0) return;
    const flags = mjModel.opt.disableflags;
    const warmstart = Float64Array.from(data.qacc_warmstart);
    try {
      mjModel.opt.disableflags = flags | DISABLE_LIMIT | DISABLE_FRICTIONLOSS;
      mujoco.mj_forward(mjModel, data);
      const rest = active.map((stop) => data.qacc[stop.dof] ?? 0);
      active.forEach((stop, i) => {
        const held = data.qfrc_applied[stop.dof] ?? 0;
        data.qfrc_applied[stop.dof] = held + 1;
        mujoco.mj_forwardSkip(mjModel, data, STAGE_VELOCITY, 1);
        data.qfrc_applied[stop.dof] = held;
        const response = (data.qacc[stop.dof] ?? 0) - (rest[i] ?? 0);
        if (!(response > 0) || !Number.isFinite(response)) return;
        const { stiffness, damping, effectiveInertia, joint } = stop.limit;
        const floor = 100 * stiffness * timestep * timestep;
        const inertia = Math.max(1 / response, floor);
        const entry = (stats[joint] ??= { steps: 0, clampedSteps: 0, minInertia: Number.POSITIVE_INFINITY, maxInertia: 0, maxOmegaDt: 0 });
        entry.steps += 1;
        if (inertia > 1 / response) entry.clampedSteps += 1;
        entry.minInertia = Math.min(entry.minInertia, inertia);
        entry.maxInertia = Math.max(entry.maxInertia, inertia);
        entry.maxOmegaDt = Math.max(entry.maxOmegaDt, Math.sqrt(stiffness / inertia) * timestep);
        mjModel.jnt_solref[2 * stop.index] = -stiffness / inertia;
        mjModel.jnt_solref[2 * stop.index + 1] = -damping / Math.sqrt(effectiveInertia * inertia);
      });
    } finally {
      mjModel.opt.disableflags = flags;
      data.qacc_warmstart.set(warmstart);
    }
  };
  return { update, stats: () => (stops.length === 0 ? undefined : stats) };
}
