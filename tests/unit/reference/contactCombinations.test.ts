/** Stops, dry friction and couplings on the same coordinates (DRV-V1b review round): no livelock, closed forms, wall-clock and run budgets. */
import { describe, expect, it } from 'vitest';
import type { SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { integrate } from '@physics-reference/dormandPrince';
import { compileLoops } from '@physics-reference/constraints';
import { type Controls, accelerations, createEnvironment } from '@physics-reference/dynamics';
import { compileTree } from '@physics-reference/tree';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { gearedPair, stopExit, stopPhysics, stoppedPendulum } from './contactFixtures';
import { body, joint, model, pendulum } from './modelFixtures';
import { timeBudgetMs } from '../../helpers/timeBudget';

const engine = createReferencePhysics();
const timed = (m: SimulationModel, duration: number, timestep = 1e-3, sampleInterval = 0.05): { trace: SimulationTrace; ms: number } => {
  const start = Date.now();
  const trace = engine.simulate(m, { duration, timestep, sampleInterval });
  return { trace, ms: Date.now() - start };
};
const last = (series: number[] | undefined): number => {
  const value = series?.at(-1);
  if (value === undefined) throw new Error('empty series');
  return value;
};
const withFriction = (m: SimulationModel, joint: string, friction: number): SimulationModel => ({
  ...m,
  bodies: m.bodies.map((b) => (b.joint?.id === joint ? { ...b, joint: { ...b.joint, friction } } : b)),
});

describe('a friction joint on its own end stop', () => {
  const [inertia, level, speed, max, stiffness, damping] = [2.05, 5, 3, 0.2, 2e4, 20];

  it('rebounds, decelerates under friction and rests where the closed form says; finishes in under 5 s', () => {
    const m = withFriction(stoppedPendulum({ max, stiffness, damping, speed, gravity: false }), 'hinge', level);
    const { trace, ms } = timed(m, 2);
    const entry = Math.sqrt(speed * speed - (2 * level * max) / inertia);
    const out = stopExit(stiffness, damping, inertia, entry);
    const rest = max + out.depth - (inertia * out.speed * out.speed) / (2 * level);
    expect(ms).toBeLessThan(timeBudgetMs(2000));
    expect(last(trace.jointPosition['hinge'])).toBeCloseTo(rest, 3);
    expect(last(trace.jointVelocity['hinge'])).toBe(0);
    expect(Math.max(...(trace.jointPosition['hinge'] ?? []))).toBeLessThan(max + 0.02);
  });

  it.each([0.05, 0.5, 5])('friction %f N·m with the stop engaged runs to the end without a hang', (friction) => {
    const m = withFriction(stoppedPendulum({ max, stiffness, damping, speed, gravity: true }), 'hinge', friction);
    const { trace, ms } = timed(m, 0.4);
    expect(ms).toBeLessThan(8000);
    expect(Math.max(...(trace.jointPosition['hinge'] ?? []))).toBeLessThan(max + 0.03);
  });
});

describe('a friction axis that is far too weak to hold a stop', () => {
  it.each([5e-9, 5e-6, 5e-3])('friction 1e-12 on a stop of K/I = 100 entered at %f m/s rebounds quickly instead of sticking', (entry) => {
    const inertia = 2.05;
    const base = stoppedPendulum({ max: 0, stiffness: 100 * inertia, damping: 0, speed: entry, gravity: false });
    const { trace, ms } = timed(withFriction(base, 'hinge', 1e-12), 0.6, 1e-3, 0.1);
    expect(ms).toBeLessThan(2000);
    // an undamped stop gives the speed back: the joint leaves the stop with the entry speed (free flight to the lower end of the run)
    expect(last(trace.jointVelocity['hinge'])).toBeCloseTo(-entry, 12 + Math.round(-Math.log10(entry)) - 8);
    expect(last(trace.jointPosition['hinge'])).toBeLessThan(0);
  });
});

describe('re-engaging a stop that a friction axis pushes back in', () => {
  it('a stop released by an outward load is engaged again once friction slips against it', () => {
    const inertia = 1;
    const base = {
      ...model(
        [
          body('blk', {
            mass: inertia,
            centerOfMass: [0, 0, 0],
            inertia: [1, 1, 1, 0, 0, 0],
            joint: joint('slide', { kind: 'prismatic', axis: [1, 0, 0], friction: 0.5 }),
          }),
        ],
        { gravity: [0, 0, 0] },
      ),
      jointPhysics: stopPhysics([{ joint: 'slide', min: -10, max: 0, stiffness: 100, damping: 0, effectiveInertia: inertia }]),
    };
    const env = createEnvironment(base, compileTree(base), compileLoops(base, compileTree(base)));
    const controls: Controls = { jointForce: [-0.02], bodyForce: new Map(), bodyMoment: new Map(), servos: [] };
    // depth 1e-4: the law asks for an outward acceleration of 0.01, the load gives 0.02: the engaged row would pull and drops out;
    // friction (0.5) then cannot hold the joint against the stop's own law and slips inward, which engages the stop again
    const contact = accelerations(env, 0, [1e-4], [0], controls).contact;
    expect(contact?.mode.stops[0]).toBe(true);
    expect(contact?.stopForce[0]).toBeGreaterThan(0);
  });
});

describe('stop, friction and gear on the same cluster', () => {
  const stop = (joint: string): NonNullable<SimulationModel['jointPhysics']> =>
    stopPhysics([{ joint, min: -10, max: 0.3, stiffness: 2e4, damping: 40, effectiveInertia: 0.3 }]);
  const geared = (gravity: boolean): SimulationModel => ({
    ...gearedPair({ ratio: 3, inertiaA: 0.04, gravity }),
    loads: () => ({ jointForces: { ja: 0.8 }, bodyForces: {} }),
  });

  it.each([
    ['stop on the input, friction on the input', 'ja', 'ja'],
    ['stop on the input, friction on the driven joint', 'ja', 'jb'],
    ['stop on the driven joint, friction on the input', 'jb', 'ja'],
    ['stop and friction on the driven joint', 'jb', 'jb'],
  ])('%s: no livelock, the stop holds, wall-clock bounded', (_name, stopped, rubbed) => {
    const base = withFriction(geared(true), rubbed, 0.05);
    const bound = stopped === 'ja' ? 0.3 : 0.9;
    const { trace, ms } = timed({ ...base, jointPhysics: stop(stopped) }, 1, 5e-4);
    expect(ms).toBeLessThan(8000);
    expect(last(trace.jointPosition[stopped])).toBeLessThan(stopped === 'ja' ? bound + 0.02 : 0.3 + 0.02);
    expect(last(trace.jointPosition['jb'])).toBeCloseTo(3 * last(trace.jointPosition['ja']), 6);
  });

  it('two stops on one gear train with friction on the input stay complementary', () => {
    const base = withFriction(geared(false), 'ja', 0.05);
    const both = {
      ...base,
      jointPhysics: stopPhysics([
        { joint: 'ja', min: -10, max: 0.3, stiffness: 2e4, damping: 40, effectiveInertia: 0.3 },
        { joint: 'jb', min: -10, max: 0.6, stiffness: 2e4, damping: 40, effectiveInertia: 0.3 },
      ]),
    };
    const { trace, ms } = timed(both, 1, 5e-4);
    expect(ms).toBeLessThan(8000);
    // the tighter stop (ja at 0.3 rad = jb at 0.9 rad against 0.6) is the jb one: ja cannot pass 0.2 rad
    expect(last(trace.jointPosition['ja'])).toBeLessThan(0.2 + 0.02);
  });
});

describe('the run budget', () => {
  it('refuses a stop too stiff for the model with the time named', () => {
    const lift = model([
      body('blk', {
        mass: 3,
        centerOfMass: [0, 0, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1], initialVelocity: -1 }),
      }),
    ]);
    const rigid = {
      ...lift,
      jointPhysics: stopPhysics([{ joint: 'lift', min: 0, max: 1, stiffness: 3e14, damping: 1e7, effectiveInertia: 3 }]),
    };
    expect(() => engine.simulate(rigid, { duration: 1, timestep: 1e-3, sampleInterval: 0.01 })).toThrow(
      /more than \d+ integration substeps \(t = /,
    );
  });

  it('refuses a chattering mode with the mode named', () => {
    const budget = { maxEvents: 10, maxSubsteps: 1e9, events: 0, substeps: 0 };
    const y = [0];
    expect(() =>
      integrate((t) => [Math.sin(1e3 * t)], y, 0, 1, 0.0125, {
        rtol: 1e-9,
        atol: 1e-12,
        maxSubsteps: 1e9,
        budgets: [budget],
        mode: (t) => String(Math.floor(t * 60) % 2),
      }),
    ).toThrow(/changes contact mode more than 10 times \(t = .*from mode '[01]'\)/);
  });

  it('the real engine refuses an impact on a rigid stop within a physics step (per-chunk cap), in bounded time, and names the time', () => {
    const lift = model([
      body('blk', {
        mass: 3,
        centerOfMass: [0, 0, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1], initialVelocity: -1 }),
      }),
    ]);
    const rigid = {
      ...lift,
      jointPhysics: stopPhysics([{ joint: 'lift', min: 0, max: 1, stiffness: 3e14, damping: 1e7, effectiveInertia: 3 }]),
    };
    const start = Date.now();
    expect(() => engine.simulate(rigid, { duration: 1, timestep: 1e-3, sampleInterval: 1e-3 })).toThrow(/\(t = \d/);
    expect(Date.now() - start).toBeLessThan(timeBudgetMs(2000));
  });

  it('a block at rest on a rigid stop (K / I = 1e10, the old chattering scenario) completes', () => {
    const lift = model([
      body('blk', {
        mass: 3,
        centerOfMass: [0, 0, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1] }),
      }),
    ]);
    const rigid = {
      ...lift,
      jointPhysics: stopPhysics([{ joint: 'lift', min: 0, max: 1, stiffness: 3e10, damping: 1e5, effectiveInertia: 3 }]),
    };
    const trace = engine.simulate(rigid, { duration: 0.2, timestep: 1e-3, sampleInterval: 0.05 });
    expect(Math.abs(trace.jointPosition['lift']?.at(-1) ?? Number.NaN)).toBeLessThan(1e-6);
  });

  it('a pendulum without contacts is unaffected', () => {
    expect(timed(pendulum({ speed: 1 }), 0.2).ms).toBeLessThan(timeBudgetMs(2000));
  });
});
