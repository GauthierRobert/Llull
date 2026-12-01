/**
 * Per-step inertia of the end stops (`limits[].inertiaMode === 'per_step'`) and of the backlash edges (`backlash.inertiaMode === 'per_step'`, a fixed tendon of
 * length ratio · q_a − q_b limited to ±gap/2: its unit force is (ratio, −1) on (q_a, q_b)). A joint limit is a direct-form soft row (solref = −K / I, −B / I,
 * acceleration level), so its natural frequency and damping ratio hold only at the inertia I it was written for. At the start of a step in which a
 * per-step stop is within reach of engaging, the constrained effective inertia of each stopped DOF is measured at the start-of-step state,
 * I = 1 / (e · (qacc(F + e) − qacc(F))), e the unit pattern of the coordinate (a joint: 1 on its DOF; a backlash edge: (ratio, −1) on the two joints): one `mj_forward` plus one acceleration-stage pass per stop (1 + N passes), with every limit row (joint and tendon
 * limits) and the dry friction disabled through `opt.disableflags` for the passes (an engaged limit or a stuck DOF would read as an inertia up to 10^4
 * times the true one; the reference engine leaves the same rows out), and the warm start restored. I is floored at `100 K dt²` (wn · dt <= 0.1), and
 * `jnt_solref` (a joint) or `tendon_solref_lim` (a backlash edge) is rewritten with K / I and B0 / sqrt(I0 I) (the damping ratio of the start pose, I0 = `effectiveInertia`) for the whole step. A measurement that
 * fails keeps the previous solref; a stop out of reach keeps it too (it cannot engage within the step).
 */

import type { SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { DISABLE_FRICTIONLOSS, DISABLE_LIMIT, type MjData, type MjModel, type MujocoModule, OBJECT_JOINT, OBJECT_TENDON } from './bindings';
import { transmissionName } from './mjcf';

/** `mjSTAGE_VEL`: see `servoSchedule.ts`. */
const STAGE_VELOCITY = 2;
/** A stop is in reach when it could be this close (rad or m) to engaging at the end of the step. */
const REACH_BAND = 1e-3;

export interface StopSchedule {
  /** Re-measure and rewrite the limit solref of every per-step stop in reach, at the current state of `data` (the loads of the coming step already applied). */
  update(): void;
  /** Per joint or transmission id (one namespace): steps measured, steps floored, smallest inertia applied, largest wn · dt (absent when the model has no per-step stop). */
  stats(): SimulationTrace['stopInertia'];
}

/** One per-step stop: where its solref lives, the DOFs of its coordinate (unit force pattern), its range and the values it was written for. */
interface Stop {
  readonly key: string;
  readonly terms: readonly { readonly dof: number; readonly qpos: number; readonly coefficient: number }[];
  readonly min: number;
  readonly max: number;
  readonly stiffness: number;
  readonly damping: number;
  readonly effectiveInertia: number;
  readonly write: (stiffness: number, damping: number) => void;
}

/** The schedule of the per-step limits and backlash edges of `model` (`update` is a no-op when it has none); one whose joint / tendon the MJCF does not have keeps its start-pose solref. */
export function createStopSchedule(mujoco: MujocoModule, mjModel: MjModel, data: MjData, model: SimulationModel): StopSchedule {
  const jointStops = (model.jointPhysics?.limits ?? []).flatMap((limit): Stop[] => {
    const index = limit.inertiaMode === 'per_step' ? mujoco.mj_name2id(mjModel, OBJECT_JOINT, limit.joint) : -1;
    if (index < 0) return [];
    return [
      {
        key: limit.joint,
        terms: [{ dof: mjModel.jnt_dofadr[index] ?? 0, qpos: mjModel.jnt_qposadr[index] ?? 0, coefficient: 1 }],
        min: limit.min,
        max: limit.max,
        stiffness: limit.stiffness,
        damping: limit.damping,
        effectiveInertia: limit.effectiveInertia,
        write: (stiffness, damping) => {
          mjModel.jnt_solref[2 * index] = stiffness;
          mjModel.jnt_solref[2 * index + 1] = damping;
        },
      },
    ];
  });
  const edgeStops = model.transmissions.flatMap((coupling): Stop[] => {
    const gap = coupling.backlash;
    const index = gap?.inertiaMode === 'per_step' ? mujoco.mj_name2id(mjModel, OBJECT_TENDON, transmissionName(coupling.id)) : -1;
    const [a, b] = [mujoco.mj_name2id(mjModel, OBJECT_JOINT, coupling.a), mujoco.mj_name2id(mjModel, OBJECT_JOINT, coupling.b)];
    if (gap === undefined || index < 0 || a < 0 || b < 0) return [];
    return [
      {
        key: coupling.id,
        terms: [
          { dof: mjModel.jnt_dofadr[a] ?? 0, qpos: mjModel.jnt_qposadr[a] ?? 0, coefficient: coupling.ratio },
          { dof: mjModel.jnt_dofadr[b] ?? 0, qpos: mjModel.jnt_qposadr[b] ?? 0, coefficient: -1 },
        ],
        min: -gap.gap / 2,
        max: gap.gap / 2,
        stiffness: gap.stiffness,
        damping: gap.damping,
        effectiveInertia: gap.effectiveInertia,
        write: (stiffness, damping) => {
          mjModel.tendon_solref_lim[2 * index] = stiffness;
          mjModel.tendon_solref_lim[2 * index + 1] = damping;
        },
      },
    ];
  });
  const stops = [...jointStops, ...edgeStops];
  const timestep = mjModel.opt.timestep;
  const stats: Record<string, { steps: number; clampedSteps: number; minInertia: number; maxInertia: number; maxOmegaDt: number }> = {};
  const sum = (stop: Stop, read: (term: Stop['terms'][number]) => number): number =>
    stop.terms.reduce((total, term) => total + term.coefficient * read(term), 0);
  const inReach = (stop: Stop): boolean => {
    const position = sum(stop, (term) => data.qpos[term.qpos] ?? 0);
    const reach =
      Math.abs(sum(stop, (term) => data.qvel[term.dof] ?? 0)) * timestep +
      Math.abs(sum(stop, (term) => data.qacc[term.dof] ?? 0)) * timestep * timestep +
      REACH_BAND;
    return position - stop.max + reach > 0 || stop.min - position + reach > 0;
  };
  const update = (): void => {
    const active = stops.filter(inReach);
    if (active.length === 0) return;
    const flags = mjModel.opt.disableflags;
    const warmstart = Float64Array.from(data.qacc_warmstart);
    const applied = Float64Array.from(data.qfrc_applied);
    try {
      mjModel.opt.disableflags = flags | DISABLE_LIMIT | DISABLE_FRICTIONLOSS;
      mujoco.mj_forward(mjModel, data);
      const rest = active.map((stop) => sum(stop, (term) => data.qacc[term.dof] ?? 0));
      active.forEach((stop, i) => {
        data.qfrc_applied.set(applied);
        for (const term of stop.terms) data.qfrc_applied[term.dof] = (applied[term.dof] ?? 0) + term.coefficient;
        mujoco.mj_forwardSkip(mjModel, data, STAGE_VELOCITY, 1);
        const response = sum(stop, (term) => data.qacc[term.dof] ?? 0) - (rest[i] ?? 0);
        if (!(response > 0) || !Number.isFinite(response)) return;
        const { stiffness, damping, effectiveInertia, key } = stop;
        const floor = 100 * stiffness * timestep * timestep;
        const inertia = Math.max(1 / response, floor);
        const entry = (stats[key] ??= { steps: 0, clampedSteps: 0, minInertia: Number.POSITIVE_INFINITY, maxInertia: 0, maxOmegaDt: 0 });
        entry.steps += 1;
        if (inertia > 1 / response) entry.clampedSteps += 1;
        entry.minInertia = Math.min(entry.minInertia, inertia);
        entry.maxInertia = Math.max(entry.maxInertia, inertia);
        entry.maxOmegaDt = Math.max(entry.maxOmegaDt, Math.sqrt(stiffness / inertia) * timestep);
        stop.write(-stiffness / inertia, -damping / Math.sqrt(effectiveInertia * inertia));
      });
    } finally {
      mjModel.opt.disableflags = flags;
      data.qfrc_applied.set(applied);
      data.qacc_warmstart.set(warmstart);
    }
  };
  return { update, stats: () => (stops.length === 0 ? undefined : stats) };
}
