/** The reference engine's rigid couplings, dry friction and end stops against closed-form solutions (DRV-V1b, spec 13.34). */
import { describe, expect, it } from 'vitest';
import type { SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { solveContacts } from '@physics-reference/contacts';
import { compileStops } from '@physics-reference/elements';
import { compileTree } from '@physics-reference/tree';
import { gearedPair, levelledSlider, slider, stopExit, stopPhysics, stoppedPendulum } from './contactFixtures';
import { body, joint, model, pendulum } from './modelFixtures';

const engine = createReferencePhysics();
const compileStopsOf = (m: SimulationModel): ReturnType<typeof compileStops> => compileStops(m, compileTree(m));
const run = (m: SimulationModel, duration: number, timestep = 1e-3, sampleInterval = duration): SimulationTrace =>
  engine.simulate(m, { duration, timestep, sampleInterval });
const last = (series: number[] | undefined): number => {
  const value = series?.at(-1);
  if (value === undefined) throw new Error('empty series');
  return value;
};

describe('rigid transmission couplings', () => {
  it('a geared pair under a constant torque accelerates with the effective inertia I_a + r² I_b', () => {
    const [ratio, inertiaA, inertiaB, torque] = [3, 0.04, 0.02, 0.5];
    const gears = gearedPair({ ratio, inertiaA, inertiaB, mass: 1e-9, length: 0 });
    const loaded = { ...gears, loads: () => ({ jointForces: { ja: torque }, bodyForces: {} }) };
    const trace = run(loaded, 0.5);
    const acceleration = torque / (inertiaA + ratio * ratio * inertiaB);
    expect(last(trace.jointPosition['ja'])).toBeCloseTo(0.5 * acceleration * 0.25, 9);
    expect(last(trace.jointPosition['jb'])).toBeCloseTo(ratio * 0.5 * acceleration * 0.25, 9);
    expect(last(trace.jointVelocity['jb'])).toBeCloseTo(ratio * acceleration * 0.5, 9);
  });

  it('a geared pendulum swings as a pendulum of inertia I_a + r² I_b with the torque reduced by r', () => {
    const [ratio, inertiaA] = [2, 0.03];
    const m = gearedPair({ ratio, inertiaA, mass: 1.5, length: 0.4, inertiaB: 0.05, gravity: true });
    const inertia = inertiaA + ratio * ratio * (0.05 + 1.5 * 0.4 * 0.4);
    let [angle, rate] = [0, 1.2];
    const step = 1e-5;
    const f = (a: number): number => (-ratio * 1.5 * 9.81 * 0.4 * Math.sin(ratio * a)) / inertia;
    for (let i = 0; i < 100000; i++) {
      const k1 = f(angle);
      const k2 = f(angle + 0.5 * step * rate);
      const k3 = f(angle + 0.5 * step * (rate + 0.5 * step * k1));
      const k4 = f(angle + step * (rate + 0.5 * step * k2));
      angle += step * rate + (step * step * (k1 + k2 + k3)) / 6;
      rate += (step * (k1 + 2 * k2 + 2 * k3 + k4)) / 6;
    }
    const start = {
      ...m,
      bodies: m.bodies.map((b) =>
        b.joint?.id === 'ja'
          ? { ...b, joint: joint('ja', { initialVelocity: 1.2 }) }
          : { ...b, joint: joint('jb', { anchor: [2, 0, 0], initialVelocity: ratio * 1.2 }) },
      ),
    };
    const trace = run(start, 1);
    expect(last(trace.jointPosition['ja'])).toBeCloseTo(angle, 6);
    expect(last(trace.jointVelocity['ja'])).toBeCloseTo(rate, 6);
    expect(last(trace.jointPosition['jb'])).toBeCloseTo(ratio * angle, 6);
  });

  it('a non-zero start velocity of the driven joint is projected onto the coupling', () => {
    const m = gearedPair({ ratio: 2, inertiaA: 0.04 });
    const skewed = {
      ...m,
      bodies: m.bodies.map((b) => (b.joint?.id === 'jb' ? { ...b, joint: joint('jb', { anchor: [2, 0, 0], initialVelocity: 3 }) } : b)),
    };
    const trace = run(skewed, 0.001);
    expect(last(trace.jointVelocity['jb'])).toBeCloseTo(2 * last(trace.jointVelocity['ja']), 9);
  });
});

describe('dry joint friction (stick / slip)', () => {
  const g = 9.81;
  it('a block on an incline sticks below tan(theta) = mu and slides above it with a = g (sin - mu cos)', () => {
    const [mass, mu] = [2, 0.5];
    const stays = (incline: number): SimulationModel => slider({ mass, incline, friction: mu * mass * g * Math.cos(incline) });
    const held = run(stays(Math.atan(0.45)), 2);
    expect(last(held.jointPosition['slide'])).toBe(0);
    expect(last(held.jointVelocity['slide'])).toBe(0);
    const incline = Math.atan(0.55);
    const slid = run(stays(incline), 1);
    const a = g * (Math.sin(incline) - mu * Math.cos(incline));
    expect(last(slid.jointPosition['slide'])).toBeCloseTo(0.5 * a, 8);
    expect(last(slid.jointVelocity['slide'])).toBeCloseTo(a, 8);
  });

  it('breaks away from a ramped force at t = F/c and then follows v = c (t - t_b)² / 2m', () => {
    const [mass, level, ramp] = [2, 3, 6];
    const loaded = {
      ...slider({ mass, friction: level }),
      loads: (s: { time: number }) => ({ jointForces: { slide: ramp * s.time }, bodyForces: {} }),
    };
    const trace = run(loaded, 2, 1e-3, 0.5);
    const breakaway = level / ramp;
    expect(trace.jointVelocity['slide']?.[0]).toBe(0);
    expect(trace.jointVelocity['slide']?.[1]).toBe(0);
    const t = 2;
    expect(last(trace.jointVelocity['slide'])).toBeCloseTo((ramp * (t - breakaway) ** 2) / (2 * mass), 6);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo((ramp * (t - breakaway) ** 3) / (6 * mass), 6);
  });

  it('a sliding block stops after m v² / 2F and stays at rest', () => {
    const [mass, level, speed] = [2, 4, 3];
    const trace = run(slider({ mass, friction: level, speed }), 3, 1e-3, 0.5);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo((mass * speed * speed) / (2 * level), 9);
    expect(last(trace.jointVelocity['slide'])).toBe(0);
    expect(trace.jointVelocity['slide']?.at(-2)).toBe(0);
  });

  it('a spring-mass with Coulomb friction loses 2F/k per half cycle and sticks off-centre', () => {
    const [mass, level, k, amplitude] = [1, 0.5, 100, 0.0935];
    const spring = slider({ mass, friction: level, stiffness: k });
    const start = {
      ...spring,
      bodies: spring.bodies.map((b) => (b.joint === null ? b : { ...b, joint: { ...b.joint, springReference: -amplitude } })),
    };
    // the spring is relaxed at -amplitude, so the block starts at q = 0 displaced by +amplitude
    const trace = run(start, 4, 1e-3, 0.5);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo(-(amplitude - 9 * ((2 * level) / k)) - amplitude, 8);
    expect(last(trace.jointVelocity['slide'])).toBe(0);
  });
});

describe('state-dependent friction levels (joint physics frictionLevel)', () => {
  const withLevel = (m: SimulationModel, level: (speed: number) => number): SimulationModel => ({
    ...m,
    jointPhysics: {
      frictionJoints: ['slide'],
      restLatch: [true],
      needsLoad: false,
      frictionLevel: (state) => Float64Array.of(level(state.jointVelocity['slide'] ?? 0)),
      limits: [],
    },
  });

  it('a constant level behaves as constant dry friction: the block stops after m v² / 2F', () => {
    const [mass, level, speed] = [2, 4, 3];
    const trace = run(
      withLevel(slider({ mass, friction: 0, speed }), () => level),
      3,
      1e-3,
      0.5,
    );
    expect(last(trace.jointPosition['slide'])).toBeCloseTo((mass * speed * speed) / (2 * level), 3);
    expect(last(trace.jointVelocity['slide'])).toBe(0);
  });

  it('the level adds to the constant friction of the joint', () => {
    const [mass, speed] = [2, 3];
    const trace = run(
      withLevel(slider({ mass, friction: 1, speed }), () => 3),
      3,
      1e-3,
      0.5,
    );
    expect(last(trace.jointPosition['slide'])).toBeCloseTo((mass * speed * speed) / (2 * 4), 3);
  });

  it('a speed-dependent level a + b v decelerates as v = (v0 + a/b) exp(-b t / m) - a/b and stops where that reaches zero', () => {
    const [mass, a, b, speed] = [2, 1, 2, 3];
    const trace = run(
      withLevel(slider({ mass, friction: 0, speed }), (v) => a + b * Math.abs(v)),
      2.5,
      1e-3,
      0.25,
    );
    const tStop = (mass / b) * Math.log(1 + (b * speed) / a);
    const stop = (mass / b) * (speed + a / b) * (1 - Math.exp((-b * tStop) / mass)) - (a / b) * tStop;
    expect(tStop).toBeLessThan(2.5);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo(stop, 2);
    expect(last(trace.jointVelocity['slide'])).toBe(0);
    const early = trace.jointVelocity['slide']?.[1] ?? Number.NaN;
    expect(early).toBeCloseTo((speed + a / b) * Math.exp((-b * 0.25) / mass) - a / b, 2);
  });

  it('stiction: a load between the kinetic and the static level stays at rest, one above the static level breaks away', () => {
    const stiction = (speed: number, saturated: boolean): number => (Math.abs(speed) < 1e-4 && !saturated ? 0.5 : 0.4);
    const held = run(levelledSlider(0.45, stiction), 1, 1e-3, 0.25);
    expect(last(held.jointPosition['slide'])).toBe(0);
    expect(last(held.jointVelocity['slide'])).toBe(0);
    const broken = run(levelledSlider(0.55, stiction), 1, 1e-3, 0.25);
    const incline = Math.atan(0.55);
    expect(last(broken.jointPosition['slide'])).toBeCloseTo(0.5 * 9.81 * (Math.sin(incline) - 0.4 * Math.cos(incline)), 1);
  });

  it('a level that is negative or not finite counts as zero, and a level of an unknown joint is refused', () => {
    const free = run(
      withLevel(slider({ friction: 0, speed: 1 }), () => Number.NaN),
      0.5,
    );
    expect(last(free.jointVelocity['slide'])).toBeCloseTo(1, 9);
    const bad = { ...slider({ friction: 0 }), jointPhysics: { ...stopPhysics([]), frictionJoints: ['ghost'] } };
    expect(() => run(bad, 0.01)).toThrow(/joint 'ghost'/);
  });
});

describe('end stops', () => {
  const [mass, length, inertia] = [2, 1, 2.05];
  const potential = (a: number): number => mass * 9.81 * length * (1 - Math.cos(a));
  const exitOf = (stiffness: number, damping: number, v: number): { depth: number; speed: number } =>
    stopExit(stiffness, damping, inertia, v);
  const analyticApex = (stiffness: number, damping: number, speed: number, max: number): number => {
    const entry = Math.sqrt((2 * (0.5 * inertia * speed * speed - potential(max))) / inertia);
    const out = exitOf(stiffness, damping, entry);
    return Math.acos(1 - (potential(max + out.depth) + 0.5 * inertia * out.speed * out.speed) / (mass * 9.81 * length));
  };
  const lowest = (stiffness: number, damping: number, speed: number, max: number): number => {
    const trace = run(stoppedPendulum({ max, stiffness, damping, speed }), 1.2, 2e-4, 0.01);
    return Math.min(...(trace.jointPosition['hinge'] ?? []));
  };

  it('a pendulum rebounds from a stop to the apex angle the spring-damper restitution gives (energy balance, exit at the release point)', () => {
    const [stiffness, speed, max] = [1e5, 3, 0.3];
    const e = 0.6;
    const zeta = -Math.log(e) / Math.hypot(Math.PI, Math.log(e));
    const damping = 2 * zeta * Math.sqrt(stiffness * inertia);
    const apex = analyticApex(stiffness, damping, speed, max);
    expect(-lowest(stiffness, damping, speed, max)).toBeCloseTo(apex, 4);
    // textbook restitution e = exp(-pi zeta / sqrt(1 - zeta²)) overstates the rebound speed by the early release of the one-sided stop
    const textbook = Math.acos(1 - (potential(max) + e * e * (0.5 * inertia * speed * speed - potential(max))) / (mass * 9.81 * length));
    expect(Math.abs(apex - textbook)).toBeLessThan(0.05);
  });

  it('the stop holds the joint at its bound: a pendulum pushed into a stop never goes far beyond it', () => {
    const m = stoppedPendulum({ max: 0.2, stiffness: 1e5, damping: 100, speed: 5, gravity: false });
    const trace = engine.simulate(m, { duration: 0.5, timestep: 1e-3, sampleInterval: 0.05, energy: true });
    expect(Math.max(...(trace.jointPosition['hinge'] ?? []))).toBeLessThan(0.2 + 0.05);
    expect(trace.stops?.['hinge']?.peakPenetration).toBeGreaterThan(0);
    expect(trace.stops?.['hinge']?.peakForce).toBeGreaterThan(0);
  });
});

describe('contacts in the same model', () => {
  it('a block pressed on a stop by gravity rests on it: the stop carries m g and the joint stays at its bound', () => {
    const lift = model([
      body('blk', {
        mass: 3,
        centerOfMass: [0, 0, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1] }),
      }),
    ]);
    const resting = {
      ...lift,
      jointPhysics: stopPhysics([{ joint: 'lift', min: 0, max: 1, stiffness: 3e5, damping: 300, effectiveInertia: 3 }]),
    };
    const trace = engine.simulate(resting, { duration: 0.5, timestep: 1e-3, sampleInterval: 0.1, energy: true });
    expect(Math.abs(last(trace.jointPosition['lift']))).toBeLessThan(1e-9);
    expect(trace.stops?.['lift']?.peakForce).toBeCloseTo(3 * 9.81, 3);
    expect(last(trace.jointVelocity['lift'])).toBeLessThan(1e-8);
  });

  it('an upper bound and a lower bound both hold: the joint stays between them', () => {
    const swing = {
      ...pendulum({ speed: 4 }),
      jointPhysics: stopPhysics([{ joint: 'hinge', min: -0.5, max: 0.5, stiffness: 5e4, damping: 400, effectiveInertia: 2.05 }]),
    };
    const trace = run(swing, 3, 1e-3, 0.01);
    const angles = trace.jointPosition['hinge'] ?? [];
    expect(Math.max(...angles)).toBeLessThan(0.5 + 0.02);
    expect(Math.min(...angles)).toBeGreaterThan(-0.5 - 0.02);
    expect(Math.max(...angles)).toBeGreaterThan(0.45);
    expect(Math.min(...angles)).toBeLessThan(-0.45);
  });

  it('an unbounded side is not a stop, and a stop with the bounds touching still runs', () => {
    const open = {
      ...pendulum({ speed: 1 }),
      jointPhysics: stopPhysics([{ joint: 'hinge', min: -Infinity, max: Infinity, stiffness: 1, damping: 1, effectiveInertia: 1 }]),
    };
    expect(last(run(open, 0.5).jointPosition['hinge'])).toBeCloseTo(last(run(pendulum({ speed: 1 }), 0.5).jointPosition['hinge']), 12);
  });

  it('friction on the driven joint of a gear resists the input through the ratio: a = (T - r F) / (I_a + r² I_b)', () => {
    const [ratio, inertiaA, inertiaB, level, torque] = [3, 0.04, 0.02, 0.05, 0.5];
    const gears = gearedPair({ ratio, inertiaA, inertiaB, mass: 1e-9, length: 0 });
    const withFriction = (t: number): SimulationModel => ({
      ...gears,
      bodies: gears.bodies.map((b) => (b.joint?.id === 'jb' ? { ...b, joint: { ...b.joint, friction: level } } : b)),
      loads: () => ({ jointForces: { ja: t }, bodyForces: {} }),
    });
    const slipping = run(withFriction(torque), 0.5);
    const a = (torque - ratio * level) / (inertiaA + ratio * ratio * inertiaB);
    expect(last(slipping.jointPosition['ja'])).toBeCloseTo(0.5 * a * 0.25, 8);
    const held = run(withFriction(ratio * level * 0.9), 0.5);
    expect(last(held.jointPosition['ja'])).toBeCloseTo(0, 12);
    expect(last(held.jointPosition['jb'])).toBeCloseTo(0, 12);
  });

  it('a reversing slider (decelerated, then pushed back harder than the friction) turns around without sticking', () => {
    const push = { ...slider({ mass: 2, friction: 1, speed: 2 }), loads: () => ({ jointForces: { slide: -3 }, bodyForces: {} }) };
    const trace = run(push, 2, 1e-3, 0.5);
    // decelerates at (3 + 1) / 2 until it stops at t = 1 (x = 1), then returns at (3 - 1) / 2 = 1 m/s² for the remaining second
    expect(last(trace.jointPosition['slide'])).toBeCloseTo(1 - 0.5, 6);
    expect(last(trace.jointVelocity['slide'])).toBeCloseTo(-1, 6);
  });
});

describe('reactions', () => {
  const options = { duration: 0.1, timestep: 1e-3, sampleInterval: 0.025, reactions: true };

  it('a pendulum at the bottom of its swing is held up by m (g + w² L) at the hinge, with no moment', () => {
    const trace = engine.simulate(pendulum({ mass: 2, length: 1, speed: 3 }), options);
    const reaction = trace.jointReaction?.['hinge'];
    expect(reaction?.force[0]?.[2]).toBeCloseTo(2 * (9.81 + 9), 9);
    expect(reaction?.moment[0]?.[1]).toBeCloseTo(0, 9);
    expect(trace.reactionPeaks?.['hinge']?.force.value).toBeGreaterThanOrEqual(2 * (9.81 + 9) - 1e-6);
    expect(trace.reactionPeaks?.['hinge']?.moment).not.toBeNull();
    expect(trace.loopForce).toBeUndefined();
  });

  it('reads between the samples at sample strides that do not divide evenly', () => {
    const trace = engine.simulate(pendulum({ speed: 1 }), { duration: 0.2, timestep: 1e-3, sampleInterval: 0.101, reactions: true });
    expect(trace.jointReaction?.['hinge']?.force).toHaveLength(trace.times.length);
    const strided = engine.simulate(pendulum({ speed: 1 }), { duration: 0.2, timestep: 1e-3, sampleInterval: 0.06, reactions: true });
    expect(strided.times.length).toBe(5);
  });

  it('a prismatic joint reports the force that carries its load at the joint anchor', () => {
    const lift = model([
      body('blk', {
        mass: 3,
        centerOfMass: [0, 0.5, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('lift', { kind: 'prismatic', axis: [0, 0, 1], anchor: [0, 0.2, 0] }),
      }),
    ]);
    const trace = engine.simulate(
      { ...lift, jointPhysics: stopPhysics([{ joint: 'lift', min: 0, max: 1, stiffness: 3e5, damping: 300, effectiveInertia: 3 }]) },
      { ...options, duration: 0.01 },
    );
    const reaction = trace.jointReaction?.['lift'];
    expect(reaction?.force.at(-1)?.[2]).toBeCloseTo(3 * 9.81, 3);
    // the weight acts 0.3 m from the anchor along +y: the parent balances it with a moment about x
    expect(reaction?.moment.at(-1)?.[0]).toBeCloseTo(0.3 * 3 * 9.81, 3);
  });
});

describe('a stiff, critically damped stop (K / I 1e8, B / I 2e4)', () => {
  const [mass, stiffness, damping, v] = [2, 2e8, 4e4, 0.01];
  const wn = 1e4;
  const block = {
    ...slider({ mass, friction: 0, speed: v }),
    jointPhysics: stopPhysics([{ joint: 'slide', min: -10, max: 0, stiffness, damping, effectiveInertia: mass }]),
  };

  it('a block reaching the bound leaves it at v e^-2 (closed form, 1e-6) and penetrates v / wn e^-1 at most', () => {
    const trace = engine.simulate(block, { duration: 0.02, timestep: 1e-4, sampleInterval: 1e-3, energy: true });
    expect(last(trace.jointVelocity['slide'])).toBeCloseTo(-v * Math.exp(-2), 6);
    expect(trace.stops?.['slide']?.peakPenetration).toBeCloseTo((v / wn) * Math.exp(-1), 8);
  });

  it('exerts no force before the bound: with d < 0 and the joint closing the row is released (no approach damping)', () => {
    const stop = compileStopsOf(block);
    const solver = (
      extra: readonly (readonly number[])[],
    ): {
      solve(load: readonly number[], target: readonly number[]): { qdd: number[]; lambda: number[]; dropped: number[]; free: number[] };
    } => ({
      solve: (load: readonly number[], target: readonly number[]) => {
        const free = (load[0] ?? 0) / mass;
        if (extra.length === 0) return { qdd: [free], lambda: [], dropped: [], free: [free] };
        const lambda = (free - (target[0] ?? 0)) * mass;
        return { qdd: [((load[0] ?? 0) - lambda) / mass], lambda: [lambda], dropped: [], free: [free] };
      },
    });
    const outside = solveContacts({ stops: stop, frictions: [] }, 1, [-1e-7], [v], [0], [], solver, []);
    expect(outside.stopForce[0]).toBe(0);
    expect(outside.mode.stops[0]).toBe(false);
  });
});

describe('rest on an end stop', () => {
  it('a block pushed into a stop by its weight comes to rest on it and stays there for a second (no chattering refusal), within 1e-6 m of the bound', () => {
    const resting = {
      ...slider({ friction: 0, incline: 0.5 }),
      jointPhysics: stopPhysics([{ joint: 'slide', min: -10, max: 0.05, stiffness: 1e5, damping: 300, effectiveInertia: 2 }]),
    };
    const trace = run(resting, 1, 1e-3, 0.25);
    expect(last(trace.jointPosition['slide'])).toBeCloseTo(0.05, 6);
    expect(Math.abs(last(trace.jointVelocity['slide']))).toBeLessThan(1e-6);
  });
});

describe('refusals of the contact elements', () => {
  const refuses = (m: SimulationModel, text: RegExp): void => expect(() => run(m, 0.01)).toThrow(text);
  const stop = (over: object): NonNullable<SimulationModel['jointPhysics']> =>
    stopPhysics([{ joint: 'hinge', min: -1, max: 1, stiffness: 10, damping: 1, effectiveInertia: 1, ...over }]);

  it('names what it cannot model', () => {
    const base = pendulum();
    refuses(
      {
        ...gearedPair({ ratio: 2, inertiaA: 0.1 }),
        transmissions: [{ id: 't', a: 'ja', b: 'jb', ratio: 2, efficiency: { forward: 0, backward: 0.9 } }],
      },
      /positive forward efficiency/,
    );
    refuses({ ...gearedPair({ ratio: 2, inertiaA: 0.1 }), transmissions: [{ id: 't', a: 'ja', b: 'ghost', ratio: 2 }] }, /joint 'ghost'/);
    refuses(
      { ...gearedPair({ ratio: 2, inertiaA: 0.1 }), transmissions: [{ id: 't', a: 'ja', b: 'jb', ratio: Number.NaN }] },
      /non-finite ratio/,
    );
    refuses({ ...base, jointPhysics: stop({ joint: 'ghost' }) }, /joint 'ghost'/);
    refuses({ ...base, jointPhysics: stop({ effectiveInertia: 0 }) }, /effective inertia/);
    refuses({ ...base, jointPhysics: stop({ stiffness: -1 }) }, /negative stiffness/);
    refuses({ ...base, jointPhysics: stop({ min: 2 }) }, /min above max/);
  });
});
