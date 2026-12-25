/**
 * Audit C-09: a motor braking a load through a lossy gearhead. Power balance at the gear mesh, which sits between the rotor and the joint
 * (independent of the code, written out here): the mesh passes T = J_o α + T_load at the joint; while T ω >= 0 the motor drives it and the shaft
 * needs T / (N η_f), while T ω < 0 the load drives the motor and the shaft gets only T η_b / N; the rotor always adds J_r N α, whole.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { execute } from '@core/commands/registry';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { IDEAL_SHEET, dataOf, inertiaBench, simulate, type DriveSeriesData } from './fixtures';

beforeAll(async () => setPhysicsEngine(await createMujocoPhysics()));
afterAll(() => setPhysicsEngine(null));

const KT = IDEAL_SHEET.torqueConstantNmPerA;
const ROTOR = 1.37e-5;
const LOAD = 1.37e-3;
const GEAR = { ratio: 10, efficiency: 0.7, efficiencyBack: 0.6 };
const [ACCEL, RAMP] = [400, 0.1];

/** Shaft torque (N·m) at joint acceleration `alpha`, speed sign +, with `load` N·m opposing the motion. */
function shaftTorque(alpha: number, load: number): number {
  const mesh = LOAD * alpha + load;
  return ROTOR * GEAR.ratio * alpha + (mesh >= 0 ? mesh / (GEAR.ratio * GEAR.efficiency) : (mesh * GEAR.efficiencyBack) / GEAR.ratio);
}

/** Speed trapezoid 0 -> 40 -> 0 rad/s in 0.1 s ramps, prescribed. */
const cycle = (sheet: Record<string, unknown> = { ...IDEAL_SHEET, rotorInertiaKgM2: ROTOR }): ReturnType<typeof inertiaBench> =>
  inertiaBench(LOAD, { sheet, gearhead: GEAR }, [
    {
      command: 'add_motion_profile',
      params: {
        id: 'w',
        quantity: 'velocity',
        unit: 'rad/s',
        start: 0,
        segments: [
          { kind: 'move', law: 'linear', to: ACCEL * RAMP, duration: RAMP },
          { kind: 'dwell', duration: RAMP },
          { kind: 'move', law: 'linear', to: 0, duration: RAMP },
        ],
      },
    },
    { command: 'set_motor_drive', params: { motor: 'm', mode: 'prescribed', profile: 'w' } },
  ]);

const near = (series: DriveSeriesData, time: number): number => series.currentA[series.times.findIndex((t) => t >= time - 1e-9)]!;

describe('motor current through a lossy gearhead', () => {
  it('simulate_motion: accelerating, coasting and braking currents follow the power through the mesh', () => {
    const data = dataOf(simulate(cycle(), { duration: 0.3, timestep: 1e-4, sampleRate: 1000, detail: 'drives', energy: true }));
    const { series } = data.drives.m;
    const [up, down] = [shaftTorque(ACCEL, 0) / KT, shaftTorque(-ACCEL, 0) / KT];
    expect(near(series, 0.05) / up).toBeCloseTo(1, 3);
    expect(Math.abs(near(series, 0.15))).toBeLessThan(1e-3 * up);
    expect(near(series, 0.25) / down).toBeCloseTo(1, 3);
    expect(data.ledger.closureRelative).toBeLessThan(1e-3);
    // over the closed cycle the gear loses (1/η_f − 1) of the load's kinetic energy going up and (1 − η_b) of it coming down
    const kinetic = 0.5 * LOAD * (ACCEL * RAMP) ** 2;
    const loss = data.ledger.entries.find((entry) => entry.kind === 'transmission_loss')!.joules;
    expect(loss / (kinetic * (1 / GEAR.efficiency - 1 + 1 - GEAR.efficiencyBack))).toBeCloseTo(1, 2);
  });

  it('size_drive: RMS current of the cycle equals the hand calculation', () => {
    const result = execute(cycle(), 'size_drive', { motor: 'm', duration: 0.3, timestep: 1e-4 });
    const demand = (result.data as { demand: { rmsCurrentA: number } }).demand;
    const rms = Math.sqrt((shaftTorque(ACCEL, 0) ** 2 + shaftTorque(-ACCEL, 0) ** 2) / 3) / KT;
    expect(demand.rmsCurrentA / rms).toBeCloseTo(1, 2);
  });

  it('torque mode: a braking shaft torque decelerates the joint at (N τ / η_b) / (J_o + N² J_r / η_b)', () => {
    const doc = inertiaBench(LOAD, { sheet: { ...IDEAL_SHEET, rotorInertiaKgM2: ROTOR }, gearhead: GEAR }, [
      {
        command: 'add_motion_profile',
        params: {
          id: 'tau',
          quantity: 'torque',
          unit: 'N*m',
          start: 0.1,
          segments: [
            { kind: 'dwell', duration: 0.1 },
            { kind: 'move', law: 'linear', to: -0.05, duration: 0.001 },
            { kind: 'dwell', duration: 0.1 },
          ],
        },
      },
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'torque', profile: 'tau' } },
    ]);
    const { series } = dataOf(simulate(doc, { duration: 0.2, timestep: 1e-4, sampleRate: 1000, detail: 'drives' })).drives.m;
    const speed = (time: number): number =>
      (series.shaftSpeedRpm[series.times.findIndex((t) => t >= time - 1e-9)]! * 2 * Math.PI) / 60 / GEAR.ratio;
    const reflected = (GEAR.ratio * GEAR.ratio * ROTOR) / GEAR.efficiencyBack;
    const expected = (-0.05 * GEAR.ratio) / GEAR.efficiencyBack / (LOAD + reflected);
    expect((speed(0.16) - speed(0.12)) / 0.04 / expected).toBeCloseTo(1, 3);
    const forward = (0.1 * GEAR.ratio * GEAR.efficiency) / (LOAD + GEAR.ratio * GEAR.ratio * ROTOR * GEAR.efficiency);
    expect((speed(0.08) - speed(0.04)) / 0.04 / forward).toBeCloseTo(1, 3);
  });

  it('a rotor that decelerates against a friction load still drives it: no braking efficiency although the shaft torque is negative', () => {
    const doc = inertiaBench(LOAD, { sheet: { ...IDEAL_SHEET, rotorInertiaKgM2: 1e-4 }, gearhead: GEAR }, []);
    const loaded = execute(doc, 'set_joint_physics', {
      joint: 'j',
      friction: { model: 'coulomb', kineticNm: 1, source: { name: 'test', grade: 'A' } },
    }).document;
    expect(loaded).not.toBe(doc);
    const run = (document: typeof doc): ReturnType<typeof execute> =>
      execute(
        execute(
          execute(document, 'add_motion_profile', {
            id: 'w',
            quantity: 'velocity',
            unit: 'rad/s',
            start: 0,
            segments: [
              { kind: 'move', law: 'linear', to: 40, duration: 0.1 },
              { kind: 'move', law: 'linear', to: 0, duration: 0.1 },
            ],
          }).document,
          'set_motor_drive',
          { motor: 'm', mode: 'prescribed', profile: 'w' },
        ).document,
        'simulate_motion',
        { duration: 0.2, timestep: 1e-4, sampleRate: 1000, detail: 'drives' },
      );
    const series = dataOf(run(loaded)).drives.m.series;
    const mesh = 1 - LOAD * ACCEL; // > 0: the load friction needs more than its inertia gives back
    const expected = (-1e-4 * GEAR.ratio * ACCEL + mesh / (GEAR.ratio * GEAR.efficiency)) / KT;
    expect(expected).toBeLessThan(0);
    expect(near(series, 0.15) / expected).toBeCloseTo(1, 2);
  });

  it('an undriven motor on a lossy gearhead weighs N² J_r / η_b on the load that accelerates it', () => {
    const doc = execute(inertiaBench(LOAD, { sheet: { ...IDEAL_SHEET, rotorInertiaKgM2: ROTOR }, gearhead: GEAR }), 'add_motor', {
      joint: 'j',
      kind: 'torque_curve',
      id: 'driver',
      torque: 0.5,
    }).document;
    const result = simulate(doc, { duration: 0.1, timestep: 1e-4, sampleRate: 1000, detail: 'series', energy: true });
    const velocity = (result.data as { series: { jointVelocity: { j: number[] } } }).series.jointVelocity.j;
    const expected = 0.5 / (LOAD + (GEAR.ratio * GEAR.ratio * ROTOR) / GEAR.efficiencyBack);
    expect((velocity[90]! - velocity[50]!) / 0.04 / expected).toBeCloseTo(1, 3);
    expect(dataOf(result).ledger.closureRelative).toBeLessThan(1e-3);
  });
});
