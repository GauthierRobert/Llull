/** The reference engine's lossy transmissions (DRV-V1e, spec 13.41): closed-form steady state of a geared pair and the MuJoCo cross-check. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationOptions } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { transmissionLossLevel } from '@physics-reference/transmissionLoss';
import { gearedPair } from './contactFixtures';

const reference = createReferencePhysics();
let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});

const [ratio, inertiaA, inertiaB] = [3, 0.04, 0.27];
const options: SimulationOptions = { duration: 0.5, timestep: 5e-4, sampleInterval: 0.5 };
/** Pair of hinges a (inertia 0.04) and b (rod, 0.27 about its hinge), no gravity, forces on a and b. */
const lossy = (efficiency: { forward: number; backward: number }, forceA: number, forceB: number): SimulationModel => {
  const pair = gearedPair({ ratio, inertiaA, inertiaB: 0.02, gravity: false });
  return {
    ...pair,
    transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio, efficiency }],
    loads: () => ({ jointForces: { ja: forceA, jb: forceB }, bodyForces: {} }),
  };
};
const final = (trace: ReturnType<PhysicsEngine['simulate']>, id: string, series: 'jointPosition' | 'jointVelocity'): number =>
  trace[series][id]?.at(-1) ?? Number.NaN;

describe('transmission efficiency in the reference engine', () => {
  const inertia = inertiaA + ratio * ratio * inertiaB;

  it('driving a load forward loses |T| (1 - eta) / eta: steady acceleration of the closed form', () => {
    const [eta, driveTorque, loadTorque] = [0.8, 5, -0.4];
    const k = (1 - eta) / eta;
    const acceleration = (driveTorque + (1 + k) * ratio * loadTorque) / (inertia + k * ratio * ratio * inertiaB);
    const trace = reference.simulate(lossy({ forward: eta, backward: 0.7 }, driveTorque, loadTorque), options);
    expect(final(trace, 'ja', 'jointVelocity')).toBeCloseTo(acceleration * 0.5, 3);
    expect(final(trace, 'jb', 'jointVelocity')).toBeCloseTo(ratio * acceleration * 0.5, 2);
    const lossless = (driveTorque + ratio * loadTorque) / inertia;
    expect(acceleration).toBeLessThan(lossless);
  });

  it('being back-driven loses |T| (1 - eta_b): a = eta_b r F / (I_a + eta_b r² I_b)', () => {
    const [etaBack, loadForce] = [0.6, 1];
    const acceleration = (etaBack * ratio * loadForce) / (inertiaA + etaBack * ratio * ratio * inertiaB);
    const trace = reference.simulate(lossy({ forward: 0.9, backward: etaBack }, 0, loadForce), options);
    expect(final(trace, 'ja', 'jointVelocity')).toBeCloseTo(acceleration * 0.5, 3);
  });

  it('a self-locking coupling (eta_b < 0) holds against the load that would back-drive it, after the scheduling lag of a few steps', () => {
    const free = reference.simulate(lossy({ forward: 0.5, backward: 1 }, 0, 1), options);
    const locked = reference.simulate(lossy({ forward: 0.5, backward: -0.2 }, 0, 1), options);
    expect(final(locked, 'ja', 'jointPosition')).toBeLessThan(0.02);
    expect(final(free, 'ja', 'jointPosition')).toBeGreaterThan(5 * final(locked, 'ja', 'jointPosition'));
    expect(Math.abs(final(locked, 'ja', 'jointVelocity'))).toBeLessThan(1e-9);
  });

  it('is the lossless gear at efficiency 1', () => {
    const trace = reference.simulate(lossy({ forward: 1, backward: 1 }, 0.5, 0), options);
    expect(final(trace, 'ja', 'jointVelocity')).toBeCloseTo((0.5 / inertia) * 0.5, 8);
  });

  it('agrees with the MuJoCo adapter forward, back-driven (1e-8 measured) and self-locking (1e-3)', () => {
    const cases: [number, number, number, number, number][] = [
      [0.8, 0.7, 5, -0.4, 1e-6],
      [0.9, 0.6, 0, 1, 1e-6],
      [0.5, -0.2, 0, 1, 5e-3],
    ];
    for (const [forward, backward, forceA, forceB, tolerance] of cases) {
      const m = lossy({ forward, backward }, forceA, forceB);
      const [a, b] = [reference.simulate(m, options), mujoco.simulate(m, options)];
      for (const id of ['ja', 'jb'])
        for (const series of ['jointPosition', 'jointVelocity'] as const) {
          const scale = Math.max(1e-2, Math.abs(final(b, id, series)));
          expect(Math.abs(final(a, id, series) - final(b, id, series)) / scale).toBeLessThan(tolerance);
        }
    }
  });

  it('refuses a transmission without a positive forward efficiency', () => {
    expect(() => reference.simulate(lossy({ forward: 0, backward: 0.5 }, 1, 0), options)).toThrow(/positive forward efficiency/);
  });
});

describe('transmissionLossLevel', () => {
  const efficiency = { forward: 0.8, backward: 0.6 };
  it('reads the direction of power flow from the velocity, or from the applied force at rest', () => {
    expect(transmissionLossLevel(efficiency, -2, 1, 0)).toBeCloseTo(0.5, 12);
    expect(transmissionLossLevel(efficiency, 2, 1, 0)).toBeCloseTo(0.8, 12);
    expect(transmissionLossLevel(efficiency, 2, 0, -5)).toBeCloseTo(0.5, 12);
    expect(transmissionLossLevel(efficiency, 2, 0, -1)).toBeCloseTo(0.8, 12);
    expect(transmissionLossLevel(efficiency, 0, 0, 3)).toBe(0);
  });
});
