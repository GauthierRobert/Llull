/** The reference engine's backlash (DRV-V1e, spec 13.42): free travel across the gap, the impact against the closed form, and MuJoCo. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { gearedPair, stopExit } from './contactFixtures';

const reference = createReferencePhysics();
let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});

const [ratio, inertiaA, gap] = [3, 0.04, 0.02];
const [stiffness, damping, effectiveInertia] = [2e5, 316, 0.5];
const backlash = { gap, stiffness, damping, effectiveInertia };

/** a coasts at `speed` (no force), b is free: the gap closes at t1 = gap / (2 r speed). */
function coasting(speed: number, over: Partial<SimulationModel['transmissions'][number]> = {}): SimulationModel {
  const pair = gearedPair({ ratio, inertiaA, inertiaB: 0.02, gravity: false });
  const [drive, ...rest] = pair.bodies;
  if (drive === undefined || drive.joint === null) throw new Error('fixture');
  return {
    ...pair,
    bodies: [{ ...drive, joint: { ...drive.joint, initialVelocity: speed } }, ...rest],
    transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio, backlash, ...over }],
  };
}
const at = (trace: SimulationTrace, id: string, series: 'jointPosition' | 'jointVelocity', k = -1): number =>
  trace[series][id]?.at(k) ?? Number.NaN;
const run = (engine: PhysicsEngine, m: SimulationModel, duration: number, timestep = 1e-4): SimulationTrace =>
  engine.simulate(m, { duration, timestep, sampleInterval: duration / 5 });

describe('backlash in the reference engine', () => {
  const speed = 1;
  const t1 = gap / (2 * ratio * speed);

  it('is free across the gap: the driven joint does not move and the input coasts, until the edge closes at t1 = gap / (2 r v)', () => {
    const trace = run(reference, coasting(speed), 0.9 * t1);
    expect(at(trace, 'jb', 'jointPosition')).toBe(0);
    expect(at(trace, 'ja', 'jointPosition')).toBeCloseTo(speed * 0.9 * t1, 12);
    expect(at(trace, 'jb', 'jointVelocity')).toBe(0);
  });

  it('engages at the edge: the penetration peaks as the soft stop law says and the driven joint leaves with the impulse P = (r v - L-dot) / (r²/I_a + 1/I_b)', () => {
    const trace = reference.simulate(coasting(speed), { duration: 0.015, timestep: 1e-4, sampleInterval: 0.015, energy: true });
    const [inertiaAOfBody, inertiaBOfRod] = [inertiaA, 0.02 + 0.25];
    const exit = stopExit(stiffness, damping, effectiveInertia, ratio * speed);
    const impulse = (ratio * speed + exit.speed) / ((ratio * ratio) / inertiaAOfBody + 1 / inertiaBOfRod);
    // stopExit's speed is the rate at which the depth closes at the release (the closing speed of L afterwards is its negative)
    expect(at(trace, 'jb', 'jointVelocity')).toBeCloseTo(impulse / inertiaBOfRod, 3);
    expect(at(trace, 'jb', 'jointVelocity')).toBeGreaterThan(0);
    // peak depth of the damped oscillator d = (v / wd) e^(-sigma t) sin(wd t) at tan(wd t) = wd / sigma
    const sigma = damping / (2 * effectiveInertia);
    const wd = Math.sqrt(stiffness / effectiveInertia - sigma * sigma);
    const tPeak = Math.atan(wd / sigma) / wd;
    const peak = ((ratio * speed) / wd) * Math.exp(-sigma * tPeak) * Math.sin(wd * tPeak);
    expect(trace.stops?.['gear']?.peakPenetration).toBeCloseTo(peak, 4);
  });

  it('agrees with the MuJoCo tendon limit on the impact, and with a lossy backlashed gear driven through the gap', () => {
    const driven = {
      ...coasting(0, { efficiency: { forward: 0.8, backward: 0.7 } }),
      loads: () => ({ jointForces: { ja: 2, jb: -0.1 }, bodyForces: {} }),
    };
    for (const [m, duration, tolerance] of [
      [coasting(speed), 0.05, 4.5e-3],
      [driven, 0.1, 1.4e-2],
    ] as const) {
      const [a, b] = [run(reference, m, duration), run(mujoco, m, duration)];
      for (const id of ['ja', 'jb'])
        for (const series of ['jointPosition', 'jointVelocity'] as const) {
          const scale = Math.max(1e-2, Math.abs(at(b, id, series)));
          expect(Math.abs(at(a, id, series) - at(b, id, series)) / scale).toBeLessThan(tolerance);
        }
    }
  });

  it('refuses a backlash that is not a gap with a positive effective inertia', () => {
    expect(() => run(reference, coasting(speed, { backlash: { ...backlash, effectiveInertia: 0 } }), 0.01)).toThrow(/backlash of 'gear'/);
    expect(() => run(reference, coasting(speed, { backlash: { ...backlash, gap: -1 } }), 0.01)).toThrow(/backlash of 'gear'/);
    expect(() => run(reference, coasting(speed, { backlash: { ...backlash, gap: 0 } }), 0.01)).toThrow(/stop band/);
    expect(() => run(reference, coasting(speed, { backlash: { ...backlash, damping: Number.NaN } }), 0.01)).toThrow(/backlash of 'gear'/);
  });
});
