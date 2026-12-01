/** The reference engine (DRV-V1) against closed-form solutions: pendulum, spring-mass, loads, servos, actuator blocks, springs, loops, refusals. */
import { describe, expect, it } from 'vitest';
import { type ActuatorBlock, SimulationDivergedError, type SimulationModel, type SimulationTrace } from '@core/dynamics/physicsEngine';
import { REFERENCE_ENGINE_NAME, createReferencePhysics } from '@physics-reference/referencePhysics';
import { GRAVITY, body, joint, model, noLoads, pendulum, rk4Pendulum } from './modelFixtures';

const engine = createReferencePhysics();
const run = (
  m: SimulationModel,
  duration: number,
  extra: { timestep?: number; sampleInterval?: number; energy?: boolean } = {},
): SimulationTrace =>
  engine.simulate(m, {
    duration,
    timestep: extra.timestep ?? 1e-3,
    sampleInterval: extra.sampleInterval ?? duration,
    ...(extra.energy === true ? { energy: true } : {}),
  });
const last = <T>(values: T[] | undefined): T => {
  const value = values?.at(-1);
  if (value === undefined) throw new Error('empty series');
  return value;
};

describe('open chains', () => {
  it('names itself', () => {
    expect(engine.name).toBe(REFERENCE_ENGINE_NAME);
  });

  it('a compound pendulum follows the nonlinear equation to 1e-8 rad (large amplitude)', () => {
    const [mass, length, inertia] = [2, 1, 0.05];
    const trace = run(pendulum({ mass, length, inertia, speed: 6 }), 1.5, { sampleInterval: 0.1 });
    const reference = rk4Pendulum((mass * GRAVITY * length) / (inertia + mass * length * length), 6, 1.5);
    expect(last(trace.jointPosition['hinge'])).toBeCloseTo(reference.angle, 8);
    expect(last(trace.jointVelocity['hinge'])).toBeCloseTo(reference.rate, 7);
    expect(trace.times).toHaveLength(16);
    expect(trace.loopResidual).toBeUndefined();
  });

  it('is deterministic: two runs give the same trace', () => {
    const a = run(pendulum({ speed: 3 }), 0.5);
    const b = run(pendulum({ speed: 3 }), 0.5);
    expect(a).toEqual(b);
  });

  it('a slider with a joint spring and damper follows the underdamped closed form', () => {
    const [mass, k, c, v0] = [2, 200, 1.2, 1];
    const slider = model(
      [
        body('cart', {
          mass,
          centerOfMass: [0, 0, 0],
          joint: joint('slide', { kind: 'prismatic', axis: [1, 0, 0], stiffness: k, damping: c, initialVelocity: v0 }),
        }),
      ],
      { gravity: [0, 0, 0] },
    );
    const trace = run(slider, 1, { sampleInterval: 0.25 });
    const wn = Math.sqrt(k / mass);
    const zeta = c / (2 * Math.sqrt(k * mass));
    const wd = wn * Math.sqrt(1 - zeta * zeta);
    trace.times.forEach((t, i) => {
      const expected = (v0 / wd) * Math.exp(-zeta * wn * t) * Math.sin(wd * t);
      expect(trace.jointPosition['slide']?.[i] ?? Number.NaN).toBeCloseTo(expected, 9);
    });
    expect(trace.bodyPosition['cart']?.at(-1)?.[0]).toBeCloseTo(last(trace.jointPosition['slide']), 12);
  });

  it('a spring reference shifts the equilibrium, armature adds inertia, gravity pulls a vertical slider', () => {
    const base = (extra: Partial<Parameters<typeof joint>[1]>): SimulationModel =>
      model([body('cart', { mass: 1, centerOfMass: [0, 0, 0], joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1], ...extra }) })]);
    expect(last(run(base({}), 0.5).jointPosition['lift'])).toBeCloseTo(-0.5 * GRAVITY * 0.25, 9);
    expect(last(run(base({ armature: 3 }), 0.5).jointPosition['lift'])).toBeCloseTo(-0.5 * (GRAVITY / 4) * 0.25, 9);
    const sprung = run(base({ stiffness: 100, springReference: 0.3, damping: 40 }), 3);
    expect(last(sprung.jointPosition['lift'])).toBeCloseTo(0.3 - GRAVITY / 100, 3);
  });

  it('a non-planar chain (two perpendicular hinges) conserves energy and orients the bodies', () => {
    const chain = model([
      body('a', { centerOfMass: [0, 0, -0.5], joint: joint('ja', { axis: [1, 0, 0], initialVelocity: 2 }) }),
      body('b', {
        parentId: 'a',
        centerOfMass: [0, 0, -1.4],
        joint: joint('jb', { anchor: [0, 0, -1], axis: [0, 1, 0], initialVelocity: 3 }),
      }),
    ]);
    const trace = run(chain, 1, { sampleInterval: 0.1, energy: true });
    const total = (trace.energy?.kinetic ?? []).map((kinetic, i) => kinetic + (trace.energy?.potential[i] ?? 0));
    total.forEach((value) => expect(value).toBeCloseTo(total[0] ?? 0, 7));
    const angle = last(trace.jointPosition['ja']);
    const quaternion = last(trace.bodyOrientation['a']);
    expect(quaternion[0]).toBeCloseTo(Math.cos(angle / 2), 9);
    expect(quaternion[1]).toBeCloseTo(Math.sin(angle / 2), 9);
  });

  it('a welded body adds its mass to its parent exactly (parallel-axis check against one merged body)', () => {
    const welded = model([
      body('rod', {
        mass: 1,
        centerOfMass: [0, 0, -0.5],
        inertia: [0.02, 0.02, 0.02, 0, 0, 0],
        joint: joint('hinge', { initialVelocity: 2 }),
      }),
      body('tip', { parentId: 'rod', mass: 0.5, centerOfMass: [0, 0, -1], inertia: [0.01, 0.01, 0.01, 0, 0, 0], joint: null, fixed: true }),
    ]);
    // merged: mass 1.5, COM at (-0.5·1 - 1·0.5)/1.5 = -2/3, inertia about the COM by the parallel-axis theorem
    const cm = (1 * 0.5 + 0.5 * 1) / 1.5;
    const inertia = 0.02 + 1 * (cm - 0.5) ** 2 + 0.01 + 0.5 * (1 - cm) ** 2;
    const merged = model([
      body('rod', {
        mass: 1.5,
        centerOfMass: [0, 0, -cm],
        inertia: [inertia, inertia, inertia, 0, 0, 0],
        joint: joint('hinge', { initialVelocity: 2 }),
      }),
    ]);
    expect(last(run(welded, 1).jointPosition['hinge'])).toBeCloseTo(last(run(merged, 1).jointPosition['hinge']), 9);
  });

  it('a body fixed to the world carries a hinged child', () => {
    const m = model([
      body('frame', { centerOfMass: [1, 0, 0], joint: null, fixed: true }),
      body('arm', { parentId: 'frame', centerOfMass: [1, 0, -1], joint: joint('shoulder', { anchor: [1, 0, 0], initialVelocity: 1 }) }),
    ]);
    const trace = run(m, 0.3);
    expect(last(trace.bodyPosition['frame'])).toEqual([1, 0, 0]);
    expect(Math.abs(last(trace.jointPosition['shoulder']))).toBeGreaterThan(0.1);
  });
});

describe('loads, springs, servos, actuators', () => {
  const slider = (id: string, axis: [number, number, number] = [1, 0, 0], mass = 2): SimulationModel =>
    model([body(id, { mass, centerOfMass: [0, 0, 0], joint: joint('slide', { kind: 'prismatic', axis }) })], { gravity: [0, 0, 0] });

  it('joint forces, body forces and body moments act as F = m a and M = I alpha', () => {
    const jointDriven = { ...slider('cart'), loads: () => ({ jointForces: { slide: 6 }, bodyForces: {} }) };
    expect(last(run(jointDriven, 0.5).jointPosition['slide'])).toBeCloseTo(0.5 * 3 * 0.25, 9);
    const forced = { ...slider('cart'), loads: () => ({ jointForces: {}, bodyForces: { cart: [8, 0, 0] as [number, number, number] } }) };
    expect(last(run(forced, 0.5).jointPosition['slide'])).toBeCloseTo(0.5 * 4 * 0.25, 9);
    const spinner = model([body('wheel', { centerOfMass: [0, 0, 0], inertia: [0.5, 0.5, 0.5, 0, 0, 0] })], {
      gravity: [0, 0, 0],
      loads: () => ({ jointForces: {}, bodyForces: {}, bodyMoments: { wheel: [0, 3, 0] as [number, number, number] } }),
    });
    expect(last(run(spinner, 0.5).jointPosition['wheel_j'])).toBeCloseTo(0.5 * 6 * 0.25, 9);
  });

  it('a point spring to the world oscillates at sqrt(k/m) about its equilibrium and conserves energy', () => {
    const spring = {
      id: 'sp',
      bodyA: 'cart',
      bodyB: 'world',
      pointA: [0, 0, 0] as [number, number, number],
      pointB: [1, 0, 0] as [number, number, number],
      stiffness: 100,
      damping: 0,
      freeLength: 0.5,
    };
    const trace = run({ ...slider('cart', [1, 0, 0], 1), springs: [spring] }, 1, { sampleInterval: 0.1, energy: true });
    trace.times.forEach((t, i) => expect(trace.jointPosition['slide']?.[i] ?? Number.NaN).toBeCloseTo(0.5 * (1 - Math.cos(10 * t)), 8));
    const total = (trace.energy?.kinetic ?? []).map((kinetic, i) => kinetic + (trace.energy?.potential[i] ?? 0));
    total.forEach((value) => expect(Math.abs(value)).toBeLessThan(1e-6));
    expect(trace.springs?.['sp']?.length[0]).toBeCloseTo(1, 12);
    expect(trace.springs?.['sp']?.force[0]).toBeCloseTo(50, 9);
  });

  it('a zero-length spring carries no force and a damped spring follows the damped solution', () => {
    const coincident = {
      id: 'sp',
      bodyA: 'cart',
      bodyB: 'world',
      pointA: [0, 0, 0] as [number, number, number],
      pointB: [0, 0, 0] as [number, number, number],
      stiffness: 100,
      damping: 1,
      freeLength: 0,
    };
    const trace = run({ ...slider('cart'), springs: [coincident] }, 0.2, { energy: true });
    expect(last(trace.jointPosition['slide'])).toBe(0);
    expect(last(trace.springs?.['sp']?.force)).toBe(0);
    const damped = run({ ...slider('cart', [1, 0, 0], 1), springs: [{ ...coincident, pointB: [1, 0, 0], freeLength: 1, damping: 4 }] }, 4);
    expect(last(damped.jointPosition['slide'])).toBeCloseTo(0, 6);
  });

  it('a scheduled speed servo reaches its target speed with no steady error; a saturated one ramps at maxForce / inertia', () => {
    const servo = (over: Partial<SimulationModel['servos'][number]>): SimulationModel => ({
      ...model([body('wheel', { centerOfMass: [0, 0, 0], inertia: [0.4, 0.4, 0.4, 0, 0, 0] })], { gravity: [0, 0, 0] }),
      servos: [{ id: 'gov', joint: 'wheel_j', targetVelocity: 5, stiffness: 1440, damping: 48, maxForce: 100, ...over }],
    });
    const scheduled = run(servo({ naturalFrequency: 60 }), 1, { timestep: 1e-3, sampleInterval: 0.25 });
    expect(last(scheduled.jointVelocity['wheel_j'])).toBeCloseTo(5, 3);
    expect(scheduled.servoForce['gov']).toHaveLength(5);
    const fallback = run(servo({}), 1.5);
    expect(last(fallback.jointVelocity['wheel_j'])).toBeCloseTo(5, 1);
    const saturated = run(servo({ maxForce: 0.8, naturalFrequency: 60 }), 1);
    expect(last(saturated.jointVelocity['wheel_j'])).toBeCloseTo(0.8 / 0.4, 2);
    const hold = run(servo({ targetVelocity: 0 }), 0.3);
    expect(last(hold.jointVelocity['wheel_j'])).toBeCloseTo(0, 6);
  });

  it('an actuator block gets the midpoint state once per step; its torque, aux, ledger and body wrenches are applied', () => {
    const calls: number[] = [];
    const block: ActuatorBlock = {
      size: 1,
      aux0: new Float64Array([0]),
      joints: ['wheel_j', 'missing'],
      ledgerLayout: [{ element: 'm', kind: 'electrical_input' }],
      advance: (state, aux, dt) => {
        calls.push(state.time);
        return {
          aux: Float64Array.of((aux[0] ?? 0) + 1),
          jointForces: Float64Array.of(2, 99),
          bodyForces: [
            { body: 'wheel', force: [0, 0, 0] },
            { body: 'nobody', force: [1, 1, 1] },
          ],
          bodyMoments: [
            { body: 'wheel', moment: [0, 1, 0] },
            { body: 'nobody', moment: [1, 1, 1] },
          ],
          ledger: Float64Array.of(0.5 * dt),
        };
      },
    };
    const m = model([body('wheel', { centerOfMass: [0, 0, 0], inertia: [0.5, 0.5, 0.5, 0, 0, 0] })], {
      gravity: [0, 0, 0],
      actuators: block,
    });
    const trace = run(m, 0.1, { timestep: 1e-3, sampleInterval: 0.05 });
    expect(calls).toHaveLength(100);
    expect(calls[0]).toBeCloseTo(5e-4, 12);
    expect(last(trace.aux?.[0])).toBe(100);
    expect(last(trace.ledger?.[0])).toBeCloseTo(0.05, 12);
    expect(last(trace.jointPosition['wheel_j'])).toBeCloseTo(0.5 * ((2 + 1) / 0.5) * 0.01, 7);
  });

  it('loads see the bodies listed in bodyStates (position, orientation, twist) and the trace records their velocity', () => {
    const seen: number[] = [];
    const m = {
      ...pendulum({ speed: 2 }),
      bodyStates: ['rod'],
      loads: (state: Parameters<SimulationModel['loads']>[0]) => {
        seen.push(state.bodies?.['rod']?.linearVelocity[0] ?? Number.NaN);
        return { jointForces: {}, bodyForces: {} };
      },
    };
    const trace = run(m, 0.1);
    expect(seen.length).toBeGreaterThan(10);
    expect(trace.bodyVelocity?.['rod']?.linear[0]).toEqual([-2, 0, 0]);
    expect(trace.bodyVelocity?.['rod']?.angular[0]).toEqual([0, 2, 0]);
  });
});

describe('closed loops', () => {
  it('a spherical loop to the world pins a swinging body: the start velocity is projected out', () => {
    const pinned = {
      ...pendulum({ speed: 1 }),
      loops: [
        {
          id: 'pin',
          kind: 'spherical' as const,
          bodyA: 'world',
          bodyB: 'rod',
          anchor: [0, 0, -1] as [number, number, number],
          axis: [0, 0, 1] as [number, number, number],
          halfSpan: 0.01,
        },
      ],
    };
    const trace = run(pinned, 0.5);
    expect(Math.abs(last(trace.jointPosition['hinge']))).toBeLessThan(1e-9);
    expect(Math.abs(last(trace.jointVelocity['hinge']))).toBeLessThan(1e-9);
    expect(trace.loopResidual ?? 1).toBeLessThan(1e-9);
  });

  it('a revolute loop between a pendulum and the world to its own hinge axis is the hinge itself (its rows are redundant and tolerated)', () => {
    const doubled = {
      ...pendulum({ speed: 2 }),
      loops: [
        {
          id: 'dup',
          kind: 'revolute' as const,
          bodyA: 'world',
          bodyB: 'rod',
          anchor: [0, 0, 0] as [number, number, number],
          axis: [0, 1, 0] as [number, number, number],
          halfSpan: 0.01,
        },
      ],
    };
    const plain = run(pendulum({ speed: 2 }), 0.5);
    const loop = run(doubled, 0.5);
    expect(last(loop.jointPosition['hinge'])).toBeCloseTo(last(plain.jointPosition['hinge']), 7);
  });

  it('a loop with a zero axis falls back to +z and then also holds the y-hinge pendulum (its orientation rows forbid the swing)', () => {
    const pinned = {
      ...pendulum({ speed: 1 }),
      loops: [
        {
          id: 'z',
          kind: 'revolute' as const,
          bodyA: 'world',
          bodyB: 'rod',
          anchor: [0, 0, 0] as [number, number, number],
          axis: [0, 0, 0] as [number, number, number],
          halfSpan: 0.01,
        },
      ],
    };
    expect(Math.abs(last(run(pinned, 0.2).jointPosition['hinge']))).toBeLessThan(1e-9);
  });
});

describe('refusals', () => {
  const refuses = (m: SimulationModel, text: RegExp): void => expect(() => run(m, 0.01)).toThrow(text);

  it('names what it does not model', () => {
    refuses(model([body('a'), body('free', { parentId: 'a', joint: null })]), /free body 'free' hangs from 'a'/);
    refuses(model([body('rod', { joint: joint('hinge', { friction: -1 }) })]), /negative or non-finite dry friction/);
    refuses({ ...pendulum(), transmissions: [{ id: 't', a: 'hinge', b: 'hinge', ratio: 1 }] }, /couples joint 'hinge' to itself/);
    refuses(
      {
        ...pendulum(),
        jointPhysics: {
          frictionJoints: ['hinge'],
          restLatch: [true],
          needsLoad: true,
          frictionLevel: () => new Float64Array(1),
          limits: [],
        },
      },
      /read the joint load/,
    );
    refuses(model([body('rod', { parentId: 'ghost' })]), /does not come before/);
    refuses(model([body('rod', { joint: joint('hinge', { axis: [0, 0, 0] }) })]), /zero axis/);
    refuses(model([body('rod', { mass: 0, inertia: [0, 0, 0, 0, 0, 0] })]), /mass matrix is not positive definite/);
    refuses(
      {
        ...pendulum(),
        springs: [
          { id: 's', bodyA: 'ghost', bodyB: 'world', pointA: [0, 0, 0], pointB: [1, 0, 0], stiffness: 1, damping: 0, freeLength: 1 },
        ],
      },
      /unknown body 'ghost'/,
    );
    refuses(
      { ...pendulum(), servos: [{ id: 'g', joint: 'ghost', targetVelocity: 1, stiffness: 1, damping: 1, maxForce: 1 }] },
      /unknown joint 'ghost'/,
    );
    refuses({ ...pendulum(), bodyStates: ['ghost'] }, /unknown body 'ghost'/);
    refuses(
      {
        ...pendulum(),
        loops: [{ id: 'l', kind: 'spherical', bodyA: 'world', bodyB: 'ghost', anchor: [0, 0, 0], axis: [0, 0, 1], halfSpan: 0.01 }],
      },
      /unknown body 'ghost'/,
    );
  });

  it('throws SimulationDivergedError when the state stops being finite', () => {
    const exploding = { ...pendulum(), loads: () => ({ jointForces: { hinge: Number.NaN }, bodyForces: {} }) };
    expect(() => run(exploding, 0.1)).toThrow(SimulationDivergedError);
  });

  it('a no-op load callback and an empty model run', () => {
    expect(run(model([]), 0.01).times).toHaveLength(2);
    expect(noLoads({ time: 0, jointPosition: {}, jointVelocity: {} }).jointForces).toEqual({});
  });
});
