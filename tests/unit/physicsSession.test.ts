import { describe, expect, it } from 'vitest';
import {
  PhysicsSessionError,
  type PhysicsEngine,
  type SimulationBody,
  type SimulationModel,
  type SimulationOptions,
} from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';

const DT = 1e-3;
const NO_LOADS: SimulationModel['loads'] = () => ({ jointForces: {}, bodyForces: {}, bodyMoments: {} });

const base = (bodies: SimulationBody[], loads: SimulationModel['loads'], bodyStates: string[] = []): SimulationModel => ({
  gravity: [0, 0, -9.81],
  bodies,
  transmissions: [],
  loops: [],
  solver: { integrator: 'rk4', loopTimeConstant: 0.02, loopImpedance: 0.9 },
  servos: [],
  loads,
  bodyStates,
});

const freeBody = (loads: SimulationModel['loads']): SimulationModel =>
  base(
    [
      {
        id: 'craft',
        parentId: null,
        mass: 2,
        centerOfMass: [0, 0, 5],
        inertia: [0.1, 0.12, 0.2, 0, 0, 0],
        joint: null,
        fixed: false,
        initialTwist: { linear: [1, 0, 0], angular: [0.1, 0, 0.3] },
      },
    ],
    loads,
    ['craft'],
  );

const pendulum = (loads: SimulationModel['loads']): SimulationModel =>
  base(
    [
      {
        id: 'arm',
        parentId: null,
        mass: 1.5,
        centerOfMass: [1, 0, 2],
        inertia: [0.05, 0.05, 0.05, 0, 0, 0],
        joint: { id: 'hinge', kind: 'revolute', anchor: [0, 0, 2], axis: [0, 1, 0], damping: 0.01, friction: 0, initialVelocity: 0.5 },
        fixed: false,
      },
    ],
    loads,
  );

const FORCE = [3, -1, 40] as const;
const MOMENT = [0.2, 0.1, -0.3] as const;

const engines: [string, () => Promise<PhysicsEngine>, (loads: SimulationModel['loads']) => SimulationModel][] = [
  ['MuJoCo', createMujocoPhysics, freeBody],
  ['reference', async () => createReferencePhysics(), pendulum],
];

describe.each(engines)('%s physics session', (_name, create, makeModel) => {
  const steps = 25;
  const options: SimulationOptions = { duration: steps * DT, timestep: DT, sampleInterval: DT };
  const heldLoads = (id: string, joint: boolean): SimulationModel['loads'] =>
    joint
      ? () => ({ jointForces: { hinge: 0.7 }, bodyForces: {} })
      : () => ({ jointForces: {}, bodyForces: { [id]: FORCE }, bodyMoments: { [id]: MOMENT } });

  it('advance over N steps with constant inputs is bit-identical to simulate', async () => {
    const engine = await create();
    const jointed = makeModel === pendulum;
    const trace = engine.simulate(makeModel(heldLoads('craft', jointed)), options);
    const session = engine.session?.(makeModel(NO_LOADS), DT);
    expect(session).toBeDefined();
    const inputs = jointed ? { jointForces: { hinge: 0.7 } } : { bodyForces: { craft: FORCE }, bodyMoments: { craft: MOMENT } };
    session?.advance(steps * DT, inputs);
    const state = session?.state();
    if (jointed) {
      expect(state?.jointPosition['hinge']).toBe(trace.jointPosition['hinge']?.at(-1));
      expect(state?.jointVelocity['hinge']).toBe(trace.jointVelocity['hinge']?.at(-1));
    } else {
      expect(state?.bodies?.['craft']?.position).toEqual(trace.bodyPosition['craft']?.at(-1));
      expect(state?.bodies?.['craft']?.orientation).toEqual(trace.bodyOrientation['craft']?.at(-1));
      expect(state?.bodies?.['craft']?.linearVelocity).toEqual(trace.bodyVelocity?.['craft']?.linear.at(-1));
    }
    expect(state?.time).toBeCloseTo(steps * DT, 12);
    session?.dispose();
  });

  it('adds the inputs to the loads of the model, bit-identical to simulate with the summed force', async () => {
    const engine = await create();
    const jointed = makeModel === pendulum;
    const f1 = [1, 2, 3] as const;
    const f2 = [0.5, -4, 7] as const;
    const m1 = [0.1, 0, 0.2] as const;
    const m2 = [0, 0.3, -0.1] as const;
    const sum = (a: readonly number[], b: readonly number[]): [number, number, number] => [
      (a[0] ?? 0) + (b[0] ?? 0),
      (a[1] ?? 0) + (b[1] ?? 0),
      (a[2] ?? 0) + (b[2] ?? 0),
    ];
    const summed = makeModel(() =>
      jointed
        ? { jointForces: { hinge: 0.4 + 0.3 }, bodyForces: {} }
        : { jointForces: {}, bodyForces: { craft: sum(f1, f2) }, bodyMoments: { craft: sum(m1, m2) } },
    );
    const split = makeModel(() =>
      jointed
        ? { jointForces: { hinge: 0.4 }, bodyForces: {} }
        : { jointForces: {}, bodyForces: { craft: [...f1] }, bodyMoments: { craft: [...m1] } },
    );
    const trace = engine.simulate(summed, options);
    const session = engine.session?.(split, DT);
    session?.advance(steps * DT, jointed ? { jointForces: { hinge: 0.3 } } : { bodyForces: { craft: f2 }, bodyMoments: { craft: m2 } });
    const state = session?.state();
    if (jointed) expect(state?.jointPosition['hinge']).toBe(trace.jointPosition['hinge']?.at(-1));
    else {
      expect(state?.bodies?.['craft']?.position).toEqual(trace.bodyPosition['craft']?.at(-1));
      expect(state?.bodies?.['craft']?.orientation).toEqual(trace.bodyOrientation['craft']?.at(-1));
    }
    session?.dispose();
  });

  it('a session advanced in several calls equals one call', async () => {
    const engine = await create();
    const a = engine.session?.(makeModel(NO_LOADS), DT);
    const b = engine.session?.(makeModel(NO_LOADS), DT);
    const inputs = makeModel === pendulum ? { jointForces: { hinge: 0.7 } } : { bodyForces: { craft: FORCE } };
    a?.advance(10 * DT, inputs);
    for (let i = 0; i < 10; i++) b?.advance(DT, inputs);
    expect(b?.state()).toEqual(a?.state());
    a?.dispose();
    b?.dispose();
  });

  it('refuses a non-finite input and an unknown id by name, and a step that is not a whole number of timesteps', async () => {
    const engine = await create();
    const session = engine.session?.(makeModel(NO_LOADS), DT);
    const id = makeModel === pendulum ? 'hinge' : 'craft';
    const bad = makeModel === pendulum ? { jointForces: { [id]: Number.NaN } } : { bodyForces: { craft: [0, Number.NaN, 0] as const } };
    expect(() => session?.advance(DT, bad)).toThrow(/INPUT_NOT_FINITE: \w+\['\w+'\] is not finite/);
    expect(() => session?.advance(DT, { bodyMoments: { ghost: [0, 0, 0] } })).toThrow(/INPUT_UNKNOWN_ID: bodyMoments names 'ghost'/);
    expect(() => session?.advance(1.5 * DT)).toThrow(PhysicsSessionError);
    expect(() => session?.advance(0)).toThrow(/STEP_NOT_MULTIPLE/);
    session?.advance(DT); // a refused call leaves the session usable
    expect(session?.state().time).toBeCloseTo(DT, 12);
    session?.dispose();
  });

  it.runIf(makeModel === pendulum)(
    'a diverging run throws and spends the session as failed (MuJoCo resets a NaN state itself)',
    async () => {
      const engine = await create();
      // a model force law that returns NaN (the inputs are validated, the model's own loads are not)
      const broken = makeModel(() => ({ jointForces: { hinge: Number.NaN }, bodyForces: { craft: [Number.NaN, 0, 0] } }));
      const session = engine.session?.(broken, DT);
      expect(() => {
        for (let i = 0; i < 50; i++) session?.advance(DT);
      }).toThrow();
      expect(() => session?.advance(DT)).toThrow(/SESSION_FAILED/);
      session?.dispose();
    },
  );

  it('dispose is idempotent and spends the session', async () => {
    const engine = await create();
    const session = engine.session?.(makeModel(NO_LOADS), DT);
    session?.dispose();
    session?.dispose();
    expect(() => session?.advance(DT)).toThrow(/SESSION_DISPOSED/);
    expect(() => session?.state()).toThrow(PhysicsSessionError);
  });
});

describe('MuJoCo session closed form', () => {
  it('free fall with no loads follows z = z0 + v t - g t^2 / 2 to 1e-9 relative', async () => {
    const engine = await createMujocoPhysics();
    const model = freeBody(NO_LOADS);
    const session = engine.session?.(model, DT);
    session?.advance(0.5);
    const z = session?.state().bodies?.['craft']?.position[2] ?? Number.NaN;
    expect(Math.abs(z - (5 - 0.5 * 9.81 * 0.25)) / z).toBeLessThan(1e-9);
    session?.dispose();
  });
});
