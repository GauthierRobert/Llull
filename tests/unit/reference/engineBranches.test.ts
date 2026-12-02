/** Edge branches of the reference engine: scheduled servos on pinned / free joints, unknown ids in loads, axes along x, the integrator guards, rotation helpers. */
import { describe, expect, it } from 'vitest';
import { SimulationDivergedError, type ActuatorBlock, type SimulationModel, type SimulationTrace } from '@core/dynamics/physicsEngine';
import { integrate } from '@physics-reference/dormandPrince';
import { quaternionOf, rotation, semiDefiniteSolver, transpose3 } from '@physics-reference/linalg';
import { mulMat3 } from '@lib/axisRotation';
import { cholesky } from '@lib/denseLinalg';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { body, joint, model, pendulum } from './modelFixtures';

const engine = createReferencePhysics();
const run = (m: SimulationModel, duration: number, timestep = 1e-3): SimulationTrace =>
  engine.simulate(m, { duration, timestep, sampleInterval: duration });
const last = (values: number[] | undefined): number => values?.at(-1) ?? Number.NaN;

describe('servos', () => {
  const wheel = (servos: SimulationModel['servos']): SimulationModel => ({
    ...model(
      [
        body('a', { centerOfMass: [0, 0, 0], inertia: [0.4, 0.4, 0.4, 0, 0, 0], joint: joint('ja') }),
        body('b', { centerOfMass: [0, 0, 0], inertia: [0.2, 0.2, 0.2, 0, 0, 0], joint: joint('jb', { anchor: [1, 0, 0] }) }),
      ],
      { gravity: [0, 0, 0] },
    ),
    servos,
  });

  it('two servos, one scheduled and one on fallback gains, each act on their own joint', () => {
    const trace = run(
      wheel([
        { id: 'sa', joint: 'ja', targetVelocity: 3, stiffness: 1440, damping: 48, maxForce: 50, naturalFrequency: 60 },
        { id: 'sb', joint: 'jb', targetVelocity: -2, stiffness: 100, damping: 10, maxForce: 50 },
      ]),
      1.5,
    );
    expect(last(trace.jointVelocity['ja'])).toBeCloseTo(3, 3);
    expect(last(trace.jointVelocity['jb'])).toBeCloseTo(-2, 1);
  });

  it('a scheduled servo with no static stiffness on a joint pinned by a loop keeps its gains and the joint stays pinned', () => {
    const pinned: SimulationModel = {
      ...pendulum(),
      loops: [{ id: 'pin', kind: 'spherical', bodyA: 'world', bodyB: 'rod', anchor: [0, 0, -1], axis: [0, 0, 1], halfSpan: 0.01 }],
      servos: [{ id: 'g', joint: 'hinge', targetVelocity: 1, stiffness: 0, damping: 0, maxForce: 1, naturalFrequency: 20 }],
    };
    expect(Math.abs(last(run(pinned, 0.05).jointPosition['hinge']))).toBeLessThan(1e-9);
  });
});

describe('loads and blocks', () => {
  it('forces on unknown bodies are ignored; a block without body moments runs', () => {
    const block: ActuatorBlock = {
      size: 0,
      aux0: new Float64Array(0),
      joints: [],
      ledgerLayout: [],
      advance: (_state, aux) => ({ aux, jointForces: new Float64Array(0), bodyForces: [], ledger: new Float64Array(0) }),
    };
    const m: SimulationModel = {
      ...pendulum({ speed: 1 }),
      actuators: block,
      loads: () => ({ jointForces: {}, bodyForces: { ghost: [1, 2, 3] }, bodyMoments: { ghost: [1, 2, 3] } }),
    };
    expect(last(run(m, 0.05).jointPosition['hinge'])).toBeGreaterThan(0.04);
  });

  it('a hinge axis along x builds a loop frame without the y fallback', () => {
    const alongX: SimulationModel = {
      ...model([body('rod', { joint: joint('hinge', { axis: [1, 0, 0], initialVelocity: 1 }) })]),
      loops: [{ id: 'dup', kind: 'revolute', bodyA: 'world', bodyB: 'rod', anchor: [0, 0, 0], axis: [1, 0, 0], halfSpan: 0.01 }],
    };
    expect(Math.abs(last(run(alongX, 0.05).jointPosition['hinge']))).toBeGreaterThan(0.01);
  });
});

describe('integrator guards', () => {
  const options = { rtol: 1e-9, atol: 1e-12, maxSubsteps: 1000 };

  it("integrates y' = -y to 1e-9 and returns a step to continue with", () => {
    const y = [1];
    const next = integrate((_t, state) => [-(state[0] ?? 0)], y, 0, 1, 0.5, options);
    expect(y[0]).toBeCloseTo(Math.exp(-1), 9);
    expect(next).toBeGreaterThan(0);
  });

  it('a non-finite error estimate, a collapsing step and too many substeps are divergence', () => {
    let calls = 0;
    // only the seventh stage (the error estimate) is non-finite: the states stay finite, the error does not
    const lastStageNaN = (): number[] => [++calls % 7 === 0 ? Number.NaN : 1];
    expect(() => integrate(lastStageNaN, [0], 0, 1, 1, options)).toThrow(SimulationDivergedError);
    expect(() => integrate(() => [1], [0], 0, 1, 1e-4, { ...options, maxSubsteps: 3 })).toThrow(SimulationDivergedError);
    expect(() => integrate((t) => [1 / (t - 0.5)], [0], 0, 1, 0.1, options)).toThrow(SimulationDivergedError);
    expect(() => integrate(() => [Number.NaN], [0], 0, 1, 0.1, options)).toThrow(SimulationDivergedError);
  });
});

describe('linear algebra helpers', () => {
  it('quaternionOf covers every dominant axis of a half turn, and the identity', () => {
    expect(quaternionOf(rotation([1, 0, 0], Math.PI)).map(Math.abs)).toEqual([
      expect.closeTo(0, 9),
      1,
      expect.closeTo(0, 9),
      expect.closeTo(0, 9),
    ]);
    expect(quaternionOf(rotation([0, 1, 0], Math.PI))[2]).toBeCloseTo(1, 9);
    expect(quaternionOf(rotation([0, 0, 1], Math.PI))[3]).toBeCloseTo(1, 9);
    expect(quaternionOf(rotation([0, 0, 1], 1))[0]).toBeCloseTo(Math.cos(0.5), 12);
    const turn = rotation([0.6, 0, 0.8], 0.7);
    const product = mulMat3(turn, transpose3(turn));
    [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((value, i) => expect(product[i]).toBeCloseTo(value, 12));
  });

  it('cholesky rejects an indefinite matrix; the semidefinite solver drops dependent rows and keeps consistent right-hand sides exact', () => {
    expect(
      cholesky(
        [
          [1, 2],
          [2, 1],
        ],
        0,
      ),
    ).toBeNull();
    const solve = semiDefiniteSolver([
      [2, 2, 0],
      [2, 2, 0],
      [0, 0, 1],
    ]);
    const x = solve([4, 4, 3]);
    expect(2 * (x[0] ?? 0) + 2 * (x[1] ?? 0)).toBeCloseTo(4, 12);
    expect(x[2]).toBeCloseTo(3, 12);
    // a dependent pair whose rows live at very different scales, next to a large independent row: the rank test is relative to each row
    for (const scale of [1e-3, 1, 1e3]) {
      const u = [1 * scale, 2 * scale];
      const big = 1e6;
      const s = [
        [u[0]! * u[0]!, u[0]! * u[1]!, 0],
        [u[1]! * u[0]!, u[1]! * u[1]!, 0],
        [0, 0, big],
      ];
      const b = [u[0]! * 3, u[1]! * 3, big * 2];
      const y = semiDefiniteSolver(s)(b);
      for (let i = 0; i < 3; i++) expect(s[i]!.reduce((sum, value, j) => sum + value * (y[j] ?? 0), 0)).toBeCloseTo(b[i]!, 6);
    }
    const swapped = semiDefiniteSolver([
      [1, 0],
      [0, 4],
    ]);
    expect(swapped([1, 8])).toEqual([1, 2]);
  });
});
