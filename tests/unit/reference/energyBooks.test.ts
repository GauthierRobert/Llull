/** The energy books of the reference engine (DRV 13.49): applied work and heat against closed forms, on the same port fields the MuJoCo adapter fills. */
import { describe, expect, it } from 'vitest';
import type { SimulationModel, SimulationOptions, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { gearedPair, levelledSlider, slider, stopExit, stopPhysics } from './contactFixtures';
import { body, model, pendulum } from './modelFixtures';

const engine = createReferencePhysics();
const last = (values: readonly number[] | undefined): number => values?.[values.length - 1] ?? Number.NaN;
const heat = (trace: SimulationTrace, element: string): number => {
  const k = trace.heat?.layout.findIndex((entry) => entry.element === element) ?? -1;
  return k < 0 ? Number.NaN : last(trace.heat?.joules[k]);
};
const kinetic = (trace: SimulationTrace): number => last(trace.energy?.kinetic);
const run = (model: SimulationModel, over: Partial<SimulationOptions> = {}): SimulationTrace =>
  engine.simulate(model, { duration: 0.5, timestep: 1e-3, sampleInterval: 0.05, energy: true, ...over });

describe('applied work', () => {
  it('a constant force on a free mass books F x: the work equals the kinetic energy gained (no heat, no layout)', () => {
    const [mass, force, duration] = [2, 3, 0.5];
    const model: SimulationModel = { ...slider({ mass, friction: 0 }), loads: () => ({ jointForces: { slide: force }, bodyForces: {} }) };
    const trace = run(model, { duration });
    const distance = (0.5 * force * duration * duration) / mass;
    expect(last(trace.energy?.appliedWork)).toBeCloseTo(force * distance, 9);
    expect(last(trace.energy?.appliedWork)).toBeCloseTo(kinetic(trace), 9);
    expect(trace.energy?.appliedWork?.[0]).toBe(0);
    expect(trace.heat).toBeUndefined();
    expect(trace.actuatorWork).toBeUndefined();
  });

  it('reports nothing without options.energy, and the trajectory is bit-identical with the books on or off', () => {
    const model = {
      ...slider({ mass: 2, friction: 0, speed: 2 }),
      jointPhysics: stopPhysics([{ joint: 'slide', min: -9, max: 0.5, stiffness: 1e5, damping: 300, effectiveInertia: 2 }]),
    };
    const [on, off] = [run(model), run(model, { energy: false })];
    expect(off.energy).toBeUndefined();
    expect(off.heat).toBeUndefined();
    expect(on.jointPosition).toEqual(off.jointPosition);
    expect(on.jointVelocity).toEqual(off.jointVelocity);
  });

  it('is bit-identical with the books on or off for a state-dependent friction level and for a tumbling free body', () => {
    const levelled = levelledSlider(0, () => 0.1, 2);
    const free = model([body('free', { joint: null, initialTwist: { linear: [1, 0.5, 0], angular: [0.3, 2, 0.7] } })]);
    for (const m of [levelled, free]) {
      const [on, off] = [run(m, { duration: 0.3 }), run(m, { duration: 0.3, energy: false })];
      expect(on.jointPosition).toEqual(off.jointPosition);
      expect(on.bodyPosition).toEqual(off.bodyPosition);
      expect(on.bodyOrientation).toEqual(off.bodyOrientation);
    }
  });

  it('a damped pendulum books no work and no heat of its own (damping heat is the plugin side): the energy it loses is c times the integral of v squared', () => {
    const base = pendulum({ speed: 1 });
    const [bodyOne] = base.bodies;
    if (bodyOne?.joint === undefined || bodyOne.joint === null) throw new Error('fixture');
    const c = 0.3;
    const model = { ...base, bodies: [{ ...bodyOne, joint: { ...bodyOne.joint, damping: c } }] };
    const trace = run(model, { duration: 2, timestep: 1e-3, sampleInterval: 1e-3 });
    const power = (trace.jointVelocity['hinge'] ?? []).map((v) => c * v * v);
    let lost = 0;
    for (let i = 1; i < power.length; i++) lost += 0.5 * ((power[i - 1] ?? 0) + (power[i] ?? 0)) * 1e-3;
    const total = (trace.energy?.kinetic ?? []).map((k, i) => k + (trace.energy?.potential[i] ?? 0));
    expect((total[0] ?? 0) - last(total)).toBeCloseTo(lost, 6);
    expect(last(trace.energy?.appliedWork)).toBe(0);
    expect(trace.heat).toBeUndefined();
  });
});

describe('friction heat', () => {
  it('a slider stopped by a state-dependent friction level F: heat F x = the kinetic energy it had, appliedWork 0', () => {
    const [mass, speed, level] = [2, 2, 3];
    const base = levelledSlider(0, () => level / (mass * 9.81), mass);
    const [carried] = base.bodies;
    if (carried?.joint === undefined || carried.joint === null) throw new Error('fixture');
    const model = { ...base, bodies: [{ ...carried, joint: { ...carried.joint, initialVelocity: speed } }] };
    const trace = run(model, { duration: 2, timestep: 1e-3, sampleInterval: 0.1 });
    expect(trace.heat?.layout).toEqual([{ element: 'friction:slide', kind: 'friction' }]);
    const distance = (mass * speed * speed) / (2 * level);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo(distance, 9);
    expect(heat(trace, 'friction:slide')).toBeCloseTo(level * distance, 9);
    expect(heat(trace, 'friction:slide')).toBeCloseTo(0.5 * mass * speed * speed, 9);
    expect(last(trace.energy?.appliedWork)).toBe(0);
    expect(trace.heat?.joules[0]?.[0]).toBe(0);
  });
});

describe('end-stop heat', () => {
  const [mass, v, stiffness, damping] = [2, 0.5, 2e6, 800];
  const block = {
    ...slider({ mass, friction: 0, speed: v }),
    jointPhysics: stopPhysics([{ joint: 'slide', min: -10, max: 0, stiffness, damping, effectiveInertia: mass }]),
  };

  it('an underdamped stop absorbs the kinetic energy of the impact: m (v^2 - v_out^2) / 2 with v_out of the closed-form restitution', () => {
    const trace = run(block, { duration: 0.05, timestep: 1e-4, sampleInterval: 0.05 });
    const exit = stopExit(stiffness, damping, mass, v);
    expect(trace.heat?.layout).toEqual([{ element: 'stop:slide', kind: 'stop' }]);
    expect(heat(trace, 'stop:slide')).toBeCloseTo(0.5 * mass * (v * v - exit.speed * exit.speed), 7);
    expect(heat(trace, 'stop:slide')).toBeCloseTo(0.5 * mass * v * v - kinetic(trace), 7);
  });

  it('mid-impact the spring still holds its energy: heat plus 1/2 K d^2 plus kinetic energy is the entry energy', () => {
    const sampled = run(block, { duration: 2e-3, timestep: 1e-5, sampleInterval: 2e-4 });
    const entry = 0.5 * mass * v * v;
    (sampled.jointPosition['slide'] ?? []).forEach((depth, i) => {
      const spring = 0.5 * stiffness * Math.max(0, depth) ** 2;
      const heatNow = sampled.heat?.joules[0]?.[i] ?? Number.NaN;
      expect(heatNow + spring + (sampled.energy?.kinetic[i] ?? Number.NaN)).toBeCloseTo(entry, 6);
    });
  });
});

describe('transmission and backlash heat', () => {
  const [ratio, inertiaA, inertiaB, efficiency] = [3, 0.04, 0.27, 0.8];
  const torque = 5;
  const lossy = (): SimulationModel => ({
    ...gearedPair({ ratio, inertiaA, inertiaB: 0.02, gravity: false }),
    transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio, efficiency: { forward: efficiency, backward: 0.7 } }],
    loads: () => ({ jointForces: { ja: torque }, bodyForces: {} }),
  });

  it('a driven gear of efficiency 0.8 loses (1 - eta)/eta of what it passes on: k r^2 I_b a (a t^2 / 2), and the books close', () => {
    const duration = 0.5;
    const trace = run(lossy(), { duration, timestep: 5e-4 });
    const k = (1 - efficiency) / efficiency;
    const acceleration = torque / (inertiaA + (1 + k) * ratio * ratio * inertiaB);
    const travel = 0.5 * acceleration * duration * duration;
    expect(trace.heat?.layout).toEqual([{ element: 'transmission:gear', kind: 'transmission_loss' }]);
    expect(heat(trace, 'transmission:gear') / (k * ratio * ratio * inertiaB * acceleration * travel)).toBeCloseTo(1, 3);
    expect(last(trace.energy?.appliedWork) / (torque * travel)).toBeCloseTo(1, 3);
    expect(last(trace.energy?.appliedWork)).toBeCloseTo(kinetic(trace) + heat(trace, 'transmission:gear'), 6);
    // the kinetic energy delivered to the output is eta of the work through the gear: heat / (heat + output) = 1 - eta
    const output = 0.5 * inertiaB * (ratio * acceleration * duration) ** 2;
    expect(heat(trace, 'transmission:gear') / (heat(trace, 'transmission:gear') + output)).toBeCloseTo(1 - efficiency, 2);
  });

  it('a lossless gear books no loss: efficiency 1 is the ideal pair', () => {
    const ideal = { ...lossy(), transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio, efficiency: { forward: 1, backward: 1 } }] };
    expect(Math.abs(heat(run(ideal), 'transmission:gear'))).toBeLessThan(1e-12);
  });

  it('a backlash edge absorbs the kinetic energy the impact loses: entry energy minus what is left, with the gap crossed free of heat', () => {
    const [gap, stiffness, damping, effectiveInertia] = [0.02, 2e5, 316, 0.5];
    const pair = gearedPair({ ratio, inertiaA, inertiaB: 0.02, gravity: false });
    const [drive, ...rest] = pair.bodies;
    if (drive?.joint === undefined || drive.joint === null) throw new Error('fixture');
    const model: SimulationModel = {
      ...pair,
      bodies: [{ ...drive, joint: { ...drive.joint, initialVelocity: 1 } }, ...rest],
      transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio, backlash: { gap, stiffness, damping, effectiveInertia } }],
    };
    const trace = run(model, { duration: 0.03, timestep: 1e-4, sampleInterval: 1e-3 });
    expect(trace.heat?.layout).toEqual([{ element: 'backlash:gear', kind: 'stop' }]);
    const series = trace.heat?.joules[0] ?? [];
    expect(Math.max(...series.slice(0, 4).map(Math.abs))).toBeLessThan(1e-9);
    expect(last(series)).toBeCloseTo((trace.energy?.kinetic[0] ?? 0) - kinetic(trace), 6);
    expect(last(series)).toBeGreaterThan(0);
  });
});
