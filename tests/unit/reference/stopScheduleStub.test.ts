/** createStopSchedule on a stub MuJoCo module: a measurement with no response keeps the solref and records nothing; flags, applied forces and warm start are restored. */
import { describe, expect, it } from 'vitest';
import type { SimulationModel } from '@core/dynamics/physicsEngine';
import type { MjData, MjModel, MujocoModule } from '@physics-mujoco/bindings';
import { createStopSchedule } from '@physics-mujoco/stopSchedule';
import { gearedPair } from './contactFixtures';

describe('stop schedule on a stub module', () => {
  it('a zero response (locked coordinate) leaves tendon_solref_lim untouched, records no stats and restores the solver state', () => {
    const pair = gearedPair({ ratio: 2, inertiaA: 1 });
    const model: SimulationModel = {
      ...pair,
      transmissions: [
        {
          id: 'gear',
          a: 'ja',
          b: 'jb',
          ratio: 2,
          backlash: { gap: 0.01, stiffness: 100, damping: 1, effectiveInertia: 0.5, inertiaMode: 'per_step' },
        },
      ],
    };
    const ids: Record<string, number> = { ja: 0, jb: 1, 'trn:gear': 0 };
    const mujoco = {
      mj_name2id: (_m: unknown, _t: number, name: string) => ids[name] ?? -1,
      mj_forward: () => undefined,
      mj_forwardSkip: () => undefined,
    };
    const mjModel = {
      jnt_dofadr: Int32Array.from([0, 1]),
      jnt_qposadr: Int32Array.from([0, 1]),
      jnt_solref: new Float64Array(4),
      tendon_solref_lim: Float64Array.from([-200, -2]),
      opt: { timestep: 1e-4, disableflags: 0 },
    };
    const data = {
      qpos: new Float64Array(2),
      qvel: new Float64Array(2),
      qacc: new Float64Array(2),
      qfrc_applied: Float64Array.from([0.5, -0.25]),
      qacc_warmstart: Float64Array.from([3, 4]),
    };
    const schedule = createStopSchedule(mujoco as unknown as MujocoModule, mjModel as unknown as MjModel, data as unknown as MjData, model);
    schedule.update();
    expect(Array.from(mjModel.tendon_solref_lim)).toEqual([-200, -2]);
    expect(schedule.stats()).toEqual({});
    expect(mjModel.opt.disableflags).toBe(0);
    expect(Array.from(data.qfrc_applied)).toEqual([0.5, -0.25]);
    expect(Array.from(data.qacc_warmstart)).toEqual([3, 4]);
  });
});
