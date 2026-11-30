/** VC-DRV-33: the reference engine against MuJoCo on couplings, dry friction and end stops, and the reactions of both (DRV-V1b, spec 13.34). */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationOptions, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { gearedPair, levelledSlider, slider, stoppedPendulum, stopPhysics } from './contactFixtures';
import { sliderCrank } from '../sliderCrankFixture';
import { buildSimulationModel } from '@dynamics/sim/simulationModel';
import { body, joint, model } from './modelFixtures';

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();

function worst(a: SimulationTrace, b: SimulationTrace, series: 'jointPosition' | 'jointVelocity' = 'jointPosition'): number {
  let largest = 0;
  for (const [id, values] of Object.entries(a[series]))
    values.forEach((value, k) => {
      largest = Math.max(largest, Math.abs(value - (b[series][id]?.[k] ?? Number.NaN)));
    });
  return largest;
}
function reactionDiff(a: SimulationTrace, b: SimulationTrace): [number, number, number, number, number, number] {
  let [force, moment, loops, scaleF, scaleM, scaleL] = [0, 0, 0, 0, 0, 0];
  for (const [id, r] of Object.entries(a.jointReaction ?? {}))
    r.force.forEach((f, k) => {
      const g = b.jointReaction?.[id]?.force[k] ?? [Number.NaN, 0, 0];
      const m = r.moment[k] ?? [0, 0, 0];
      const n = b.jointReaction?.[id]?.moment[k] ?? [Number.NaN, 0, 0];
      force = Math.max(force, Math.hypot(f[0] - g[0], f[1] - g[1], f[2] - g[2]));
      moment = Math.max(moment, Math.hypot(m[0] - n[0], m[1] - n[1], m[2] - n[2]));
      scaleF = Math.max(scaleF, Math.hypot(...f));
      scaleM = Math.max(scaleM, Math.hypot(...m));
    });
  for (const [id, series] of Object.entries(a.loopForce ?? {}))
    series.forEach((f, k) => {
      const g = b.loopForce?.[id]?.[k] ?? [Number.NaN, 0, 0];
      loops = Math.max(loops, Math.hypot(f[0] - g[0], f[1] - g[1], f[2] - g[2]));
      scaleL = Math.max(scaleL, Math.hypot(...f));
    });
  return [force, scaleF, moment, scaleM, loops, scaleL];
}
const both = (m: SimulationModel, options: SimulationOptions): [SimulationTrace, SimulationTrace] => [
  reference.simulate(m, options),
  mujoco.simulate(m, options),
];

describe('couplings, friction and stops against MuJoCo (VC-DRV-33)', () => {
  const coarse = { duration: 1, timestep: 5e-4, sampleInterval: 0.05 };

  it('stiction (static 0.5, kinetic 0.4 of the normal load): both engines hold at tan θ = 0.45 and break away at 0.55', () => {
    const stiction = (speed: number, saturated: boolean): number => (Math.abs(speed) < 1e-4 && !saturated ? 0.5 : 0.4);
    const [held, heldMujoco] = both(levelledSlider(0.45, stiction), coarse);
    expect(worst(held, heldMujoco)).toBeLessThan(1e-6);
    expect(held.jointPosition['slide']?.at(-1)).toBe(0);
    const [slid, slidMujoco] = both(levelledSlider(0.55, stiction), coarse);
    expect(slid.jointPosition['slide']?.at(-1) ?? 0).toBeGreaterThan(0.1);
    expect(worst(slid, slidMujoco)).toBeLessThan(1e-3);
  });

  it('a Stribeck level (kinetic 0.3 + 0.2 exp(-(v / 0.05)²) of the normal load) agrees on a sliding block, the gap is first order in the step (both engines freeze the level over a step)', () => {
    const stribeck = (speed: number): number => 0.3 + 0.2 * Math.exp(-((speed / 0.05) ** 2));
    const gapAt = (timestep: number): number => {
      const [a, b] = both(levelledSlider(0.7, stribeck), { ...coarse, timestep });
      expect(a.jointPosition['slide']?.at(-1) ?? 0).toBeGreaterThan(0.5);
      return worst(a, b);
    };
    const [coarseGap, fineGap] = [gapAt(1e-3), gapAt(5e-4)];
    expect(coarseGap).toBeLessThan(5e-3);
    expect(fineGap / coarseGap).toBeGreaterThan(0.4);
    expect(fineGap / coarseGap).toBeLessThan(0.6);
  });

  const last = (trace: SimulationTrace, id: string): number => trace.jointPosition[id]?.at(-1) ?? Number.NaN;

  it('a geared pair under a torque with gravity agrees within 1e-8 rad (measured 1.7e-10)', () => {
    const geared = gearedPair({ ratio: 3, inertiaA: 0.04, gravity: true });
    const [a, b] = both({ ...geared, loads: () => ({ jointForces: { ja: 0.5 }, bodyForces: {} }) }, coarse);
    expect(worst(a, b)).toBeLessThan(1e-8);
    expect(worst(a, b, 'jointVelocity')).toBeLessThan(1e-8);
  });

  it('a block slipping down an incline agrees within 1e-9 m and one held by friction within 1e-6 m (soft friction row of MuJoCo)', () => {
    const slipping = Math.atan(0.7);
    const [a, b] = both(slider({ mass: 2, incline: slipping, friction: 0.5 * 2 * 9.81 * Math.cos(slipping) }), coarse);
    expect(worst(a, b)).toBeLessThan(1e-9);
    const holding = Math.atan(0.4);
    const [c, d] = both(slider({ mass: 2, incline: holding, friction: 0.5 * 2 * 9.81 * Math.cos(holding) }), coarse);
    expect(worst(c, d)).toBeLessThan(1e-6);
    expect(last(c, 'slide')).toBe(0);
  });

  it('a decelerating block agrees within 1e-5 m and 2e-3 m/s (MuJoCo creeps for a few steps at the stop)', () => {
    const [a, b] = both(slider({ mass: 2, friction: 4, speed: 3 }), { duration: 2, timestep: 5e-4, sampleInterval: 0.05 });
    expect(worst(a, b)).toBeLessThan(1e-5);
    expect(worst(a, b, 'jointVelocity')).toBeLessThan(2e-3);
  });

  it('a force ramp breaks away at the same instant (1e-5 m) and a spring-mass with Coulomb friction comes to rest within 1e-5 m of MuJoCo', () => {
    const ramp = {
      ...slider({ mass: 2, friction: 3 }),
      loads: (s: { time: number }) => ({ jointForces: { slide: 6 * s.time }, bodyForces: {} }),
    };
    const [a, b] = both(ramp, { duration: 2, timestep: 5e-4, sampleInterval: 0.05 });
    expect(worst(a, b)).toBeLessThan(1e-5);
    const spring = slider({ mass: 1, friction: 0.5, stiffness: 100 });
    const displaced = {
      ...spring,
      bodies: spring.bodies.map((x) => (x.joint === null ? x : { ...x, joint: { ...x.joint, springReference: -0.0935 } })),
    };
    const [c, d] = both(displaced, { duration: 4, timestep: 5e-4, sampleInterval: 0.05 });
    expect(worst(c, d)).toBeLessThan(1e-3);
    expect(Math.abs(last(c, 'slide') - last(d, 'slide'))).toBeLessThan(1e-5);
  });

  it('a pendulum rebounding from an end stop agrees within 5e-3 rad and 2e-2 rad/s (impedance 0.9999 and the step of MuJoCo)', () => {
    const [a, b] = both(stoppedPendulum({ max: 0.3, stiffness: 1e5, damping: 150, speed: 3 }), {
      duration: 1.2,
      timestep: 2e-4,
      sampleInterval: 0.01,
    });
    expect(worst(a, b)).toBeLessThan(5e-3);
    expect(worst(a, b, 'jointVelocity')).toBeLessThan(2e-2);
  });

  it('couplings, friction on the driven joint and a stop on the input together agree within 1e-4 rad', () => {
    const gears = gearedPair({ ratio: 3, inertiaA: 0.04, gravity: true });
    const combined: SimulationModel = {
      ...gears,
      bodies: gears.bodies.map((x) => (x.joint?.id === 'jb' ? { ...x, joint: { ...x.joint, friction: 0.05 } } : x)),
      loads: () => ({ jointForces: { ja: 0.6 }, bodyForces: {} }),
      jointPhysics: stopPhysics([{ joint: 'ja', min: -10, max: 0.4, stiffness: 2e4, damping: 40, effectiveInertia: 0.2 }]),
    };
    const [a, b] = both(combined, { duration: 1.5, timestep: 2e-4, sampleInterval: 0.01 });
    expect(worst(a, b)).toBeLessThan(1e-4);
    expect(worst(a, b, 'jointVelocity')).toBeLessThan(1e-3);
  });
});

describe('reactions against MuJoCo (VC-DRV-33)', () => {
  const options = { duration: 0.3, timestep: 2e-4, sampleInterval: 0.01, reactions: true };

  it('an open chain with perpendicular hinges: joint forces, moments and their peaks agree within 1e-9 (measured 1e-13)', () => {
    const chain = model([
      body('a', { mass: 1.2, centerOfMass: [0, 0, -0.4], joint: joint('ja', { axis: [1, 0, 0], initialVelocity: 1.5 }) }),
      body('b', {
        parentId: 'a',
        mass: 0.7,
        centerOfMass: [0, 0, -1.1],
        inertia: [0.02, 0.03, 0.01, 0, 0, 0],
        joint: joint('jb', { anchor: [0, 0, -0.8], axis: [0, 1, 0], initialVelocity: -2 }),
      }),
    ]);
    const [a, b] = both(chain, options);
    const [force, forceScale, moment, momentScale] = reactionDiff(a, b);
    expect(forceScale).toBeGreaterThan(20);
    expect(momentScale).toBeGreaterThan(1);
    expect(force).toBeLessThan(1e-9);
    expect(moment).toBeLessThan(1e-9);
    for (const id of ['ja', 'jb']) {
      expect(a.reactionPeaks?.[id]?.force.value).toBeCloseTo(b.reactionPeaks?.[id]?.force.value ?? Number.NaN, 8);
      expect(a.reactionPeaks?.[id]?.moment?.value).toBeCloseTo(b.reactionPeaks?.[id]?.moment?.value ?? Number.NaN, 8);
    }
  });

  it('a slider-crank: joint and loop forces agree within 1 % of their peak (the planar loop leaves the moments indeterminate: not compared)', () => {
    const { doc } = sliderCrank({ wrist: 'revolute', crankRpm: 600 });
    const built = buildSimulationModel(doc, 5e-5);
    if ('error' in built) throw new Error(built.error);
    const [a, b] = both(built.model, { duration: 0.05, timestep: 5e-5, sampleInterval: 0.005, reactions: true });
    const [force, forceScale, , , loops, loopScale] = reactionDiff(a, b);
    expect(loopScale).toBeGreaterThan(50);
    expect(force).toBeLessThan(0.01 * forceScale);
    expect(loops).toBeLessThan(0.01 * loopScale);
  });
});
