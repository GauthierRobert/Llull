/** VC-DRV-31: the reference engine against MuJoCo on a 3D double pendulum (open chain) and a slider-crank cycle (loop). */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { buildSimulationModel } from '@dynamics/sim/simulationModel';
import { sliderCrank } from '../sliderCrankFixture';
import { body, joint, model } from './modelFixtures';

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();

function worstAngleDifference(a: SimulationTrace, b: SimulationTrace): number {
  let worst = 0;
  for (const [id, series] of Object.entries(a.jointPosition))
    series.forEach((value, k) => {
      worst = Math.max(worst, Math.abs(value - (b.jointPosition[id]?.[k] ?? Number.NaN)));
    });
  return worst;
}

describe('reference engine against MuJoCo (VC-DRV-31)', () => {
  it('a double pendulum with perpendicular hinges agrees within 1e-6 rad over 1 s', () => {
    const chain: SimulationModel = model([
      body('a', { mass: 1.2, centerOfMass: [0, 0, -0.4], joint: joint('ja', { axis: [1, 0, 0], initialVelocity: 1.5 }) }),
      body('b', {
        parentId: 'a',
        mass: 0.7,
        centerOfMass: [0, 0, -1.1],
        inertia: [0.02, 0.03, 0.01, 0, 0, 0],
        joint: joint('jb', { anchor: [0, 0, -0.8], axis: [0, 1, 0], initialVelocity: -2 }),
      }),
    ]);
    const options = { duration: 1, timestep: 5e-5, sampleInterval: 0.05 };
    const difference = worstAngleDifference(reference.simulate(chain, options), mujoco.simulate(chain, options));
    expect(difference).toBeLessThan(1e-6);
  });

  it('a slider-crank cycle agrees within 1e-4 rad (soft closure on MuJoCo)', () => {
    const { doc } = sliderCrank({ wrist: 'revolute', crankRpm: 600 });
    const built = buildSimulationModel(doc, 5e-5);
    if ('error' in built) throw new Error(built.error);
    const options = { duration: 0.1, timestep: 5e-5, sampleInterval: 0.005 };
    const a = reference.simulate(built.model, options);
    const b = mujoco.simulate(built.model, options);
    const difference = worstAngleDifference(a, b);
    expect(difference).toBeLessThan(1e-4);
    expect(a.loopResidual ?? 1).toBeLessThan(1e-9);
  });
});
