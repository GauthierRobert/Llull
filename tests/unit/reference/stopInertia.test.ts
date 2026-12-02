/** DRV-M3 per-step end-stop inertia (spec 23, 13.45): closed form on a two-link arm at two configurations, MuJoCo vs the reference engine, default bit identity. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationBody, SimulationModel, SimulationOptions } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { restitutionOfDamping } from '@lib/stopRestitution';
import { buildSimulationModel } from '@dynamics/sim/simulationModel';
import { sliderCrank } from '../sliderCrankFixture';
import { type StopInertiaStats, measuredStops } from '@physics-reference/stopSchedule';
import { gearedPair, stopPhysics } from './contactFixtures';
import { body, joint, model } from './modelFixtures';

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();

const [M1, L1, J1, M2, C2, J2] = [2, 0.6, 0.02, 1, 0.3, 0.01];
const STIFFNESS = 8000;
const ZETA = 0.2;
const SPEED = 1;
const STOP = 0.3;

/** Shoulder `j1` about +y with a stop at STOP, free elbow `j2` whose link-2 COM sits at angle `phi` from link 1: closed-form constrained inertia of j1. */
function arm(
  phi: number,
  mode: 'fixed' | 'per_step',
  fixedInertia: number,
  extra: Partial<SimulationModel> = {},
  elbowSpeed = 0,
): SimulationModel {
  const scalar = (value: number): SimulationBody['inertia'] => [value, value, value, 0, 0, 0];
  const base = model(
    [
      body('l1', { mass: M1, centerOfMass: [L1 / 2, 0, 0], inertia: scalar(J1), joint: joint('j1', { initialVelocity: SPEED }) }),
      body('l2', {
        parentId: 'l1',
        mass: M2,
        centerOfMass: [L1 + C2 * Math.cos(phi), 0, C2 * Math.sin(phi)],
        inertia: scalar(J2),
        joint: joint('j2', { anchor: [L1, 0, 0], initialVelocity: elbowSpeed }),
      }),
    ],
    { gravity: [0, 0, 0], ...extra },
  );
  const damping = 2 * ZETA * Math.sqrt(STIFFNESS * fixedInertia);
  return {
    ...base,
    jointPhysics: stopPhysics([
      {
        joint: 'j1',
        min: -10,
        max: STOP,
        stiffness: STIFFNESS,
        damping,
        effectiveInertia: fixedInertia,
        ...(mode === 'per_step' ? { inertiaMode: 'per_step' } : {}),
      },
    ]),
  };
}

/** I_eff of j1 with a free elbow: M11 - M12² / M22. */
function inertiaAt(phi: number): number {
  const h1 = J1 + M1 * (L1 / 2) ** 2;
  const m11 = h1 + J2 + M2 * (L1 * L1 + C2 * C2 + 2 * L1 * C2 * Math.cos(phi));
  const m12 = J2 + M2 * (C2 * C2 + L1 * C2 * Math.cos(phi));
  const m22 = J2 + M2 * C2 * C2;
  return m11 - (m12 * m12) / m22;
}

/** Peak penetration of a one-sided damped stop (d'' = -wn² d - 2 ζ wn d', entry speed v): v / wn · exp(-ζ / sqrt(1-ζ²) · atan(sqrt(1-ζ²) / ζ)). */
const peak = (wn: number, speed: number): number => {
  const root = Math.sqrt(1 - ZETA * ZETA);
  return (speed / wn) * Math.exp((-ZETA / root) * Math.atan(root / ZETA));
};

const options: SimulationOptions = { duration: 0.6, timestep: 1e-4, sampleInterval: 1e-4 };
type Trace = ReturnType<PhysicsEngine['simulate']>;

/** What the run did at the stop: entry sample (first q1 >= STOP), the elbow angle there, the peak penetration and the speed at the first sample back inside. */
function contact(trace: Trace): { entrySpeed: number; elbow: number; peak: number; exitSpeed: number } {
  const q1 = trace.jointPosition.j1 ?? [];
  const entry = q1.findIndex((value) => value >= STOP);
  const exit = q1.findIndex((value, k) => k > entry && value < STOP);
  return {
    entrySpeed: trace.jointVelocity.j1?.[entry] ?? Number.NaN,
    elbow: trace.jointPosition.j2?.[entry] ?? Number.NaN,
    peak: Math.max(...q1) - STOP,
    exitSpeed: trace.jointVelocity.j1?.[exit] ?? Number.NaN,
  };
}

/** [elbow angle of the model pose, elbow speed]: the elbow stays put, or swings 0.54 rad (I 0.285 -> 0.447) before the arm reaches the stop. */
const SCENARIOS = [
  [0, 0],
  [0.4, -2],
] as const;

describe('per-step end-stop inertia (DRV-M3)', () => {
  const start = inertiaAt(0.4);

  it('the effective inertia at contact of the swinging arm is 50 % above its start-pose value', () => {
    expect(inertiaAt(0.4 + 0.54) / inertiaAt(0.4)).toBeGreaterThan(1.5);
  });

  for (const [name, pick] of [
    ['reference', () => reference],
    ['MuJoCo', () => mujoco],
  ] as const) {
    const engine = { simulate: (m: SimulationModel, o: SimulationOptions): Trace => pick().simulate(m, o) };
    it(`${name}: per_step peak penetration is v / wn · f(zeta) with wn = sqrt(K / I(q at contact)); a fixed start-pose inertia keeps wn = sqrt(K / I0)`, () => {
      const rows = SCENARIOS.map(([phi, elbowSpeed]) => {
        const perStep = contact(engine.simulate(arm(phi, 'per_step', inertiaAt(phi), {}, elbowSpeed), options));
        const fixed = contact(engine.simulate(arm(phi, 'fixed', inertiaAt(phi), {}, elbowSpeed), options));
        const atContact = inertiaAt(phi - perStep.elbow);
        return { phi, perStep, fixed, atContact, specified: peak(Math.sqrt(STIFFNESS / atContact), perStep.entrySpeed) };
      });
      for (const row of rows) {
        expect(Math.abs(row.perStep.peak / row.specified - 1)).toBeLessThan(0.1);
        // fixed: wn from the start-pose inertia of the model, whatever the inertia at contact
        const wrong = peak(Math.sqrt(STIFFNESS / inertiaAt(row.phi)), row.fixed.entrySpeed);
        expect(Math.abs(row.fixed.peak / wrong - 1)).toBeLessThan(0.06);
      }
      // the arm whose elbow swung before contact: the start-pose inertia is no longer the one at contact, and only per_step follows it
      const swung = rows[1];
      expect(Math.abs((swung?.atContact ?? 0) / inertiaAt(0.4) - 1)).toBeGreaterThan(0.15);
      expect(Math.abs((swung?.fixed.peak ?? 0) / (swung?.specified ?? 1) - 1)).toBeGreaterThan(0.15);
      // the elbow that stayed put: both laws agree
      expect(Math.abs((rows[0]?.fixed.peak ?? 0) / (rows[0]?.perStep.peak ?? 1) - 1)).toBeLessThan(0.01);
    });

    it(`${name}: the exit-speed ratio is the restitution of zeta (it does not depend on the inertia)`, () => {
      for (const [phi, elbowSpeed] of SCENARIOS) {
        const result = contact(engine.simulate(arm(phi, 'per_step', inertiaAt(phi), {}, elbowSpeed), options));
        expect(Math.abs(-result.exitSpeed / result.entrySpeed / restitutionOfDamping(ZETA) - 1)).toBeLessThan(0.06);
      }
    });
  }

  it('MuJoCo and the reference engine agree on the stopped joint with per_step inertia while the elbow swings', () => {
    const model = arm(0.4, 'per_step', start, {}, 3);
    const a = contact(reference.simulate(model, options));
    const b = contact(mujoco.simulate(model, options));
    expect(Math.abs(a.peak / b.peak - 1)).toBeLessThan(0.02);
    expect(Math.abs(a.entrySpeed / b.entrySpeed - 1)).toBeLessThan(0.01);
    expect(Math.abs(a.exitSpeed / b.exitSpeed - 1)).toBeLessThan(0.02);
  });

  it('a stop without inertiaMode and one with inertiaMode "fixed" give bit-identical traces on both engines', () => {
    const plain = arm(0.4, 'fixed', start, {}, 3);
    const explicit: SimulationModel = {
      ...plain,
      jointPhysics: stopPhysics((plain.jointPhysics?.limits ?? []).map((limit) => ({ ...limit, inertiaMode: 'fixed' as const }))),
    };
    for (const engine of [reference, mujoco]) {
      expect(JSON.stringify(engine.simulate(explicit, options))).toBe(JSON.stringify(engine.simulate(plain, options)));
    }
  });
});

describe('per-step end-stop inertia on a closed loop (slider-crank)', () => {
  const [R, ROD, PISTON, CRANK_INERTIA, K, START_DEG] = [0.0492125, 0.15, 0.4, 0.0001, 200, 15];
  const start = (START_DEG * Math.PI) / 180;
  /** Inertia the crank pushes: its own plus the piston reflected through dx/dtheta (the rod is 1 g). */
  const inertiaAtCrank = (theta: number): number => {
    const root = Math.sqrt(ROD * ROD - (R * Math.sin(theta)) ** 2);
    const slope = -R * Math.sin(theta) - (R * R * Math.sin(theta) * Math.cos(theta)) / root;
    return CRANK_INERTIA + PISTON * slope * slope;
  };
  const crankModel = (mode: 'fixed' | 'per_step'): SimulationModel => {
    const { doc } = sliderCrank({ wrist: 'revolute', crankRpm: 120, crankInertia: CRANK_INERTIA, startDeg: START_DEG, pistonKg: PISTON });
    const built = buildSimulationModel(doc, 5e-5);
    if ('error' in built) throw new Error(built.error);
    const inertia = inertiaAtCrank(start);
    const damping = 2 * ZETA * Math.sqrt(K * inertia);
    return {
      ...built.model,
      gravity: [0, 0, 0],
      jointPhysics: stopPhysics([
        {
          joint: 'crank_j',
          min: -10,
          max: 0.3,
          stiffness: K,
          damping,
          effectiveInertia: inertia,
          ...(mode === 'per_step' ? { inertiaMode: 'per_step' as const } : {}),
        },
      ]),
    };
  };
  const run = { duration: 0.06, timestep: 5e-5, sampleInterval: 5e-5 };
  const crank = (trace: Trace): { entrySpeed: number; peak: number } => {
    const q = trace.jointPosition['crank_j'] ?? [];
    const entry = q.findIndex((value) => value >= 0.3);
    return { entrySpeed: trace.jointVelocity['crank_j']?.[entry] ?? Number.NaN, peak: Math.max(...q) - 0.3 };
  };

  it('both engines: per_step peak penetration follows I(theta at contact) of the closed loop, fixed keeps the start-pose frequency', () => {
    const results = [reference, mujoco].map((engine) => ({
      perStep: crank(engine.simulate(crankModel('per_step'), run)),
      fixed: crank(engine.simulate(crankModel('fixed'), run)),
    }));
    const atContact = inertiaAtCrank(start + 0.3);
    expect(atContact / inertiaAtCrank(start)).toBeGreaterThan(1.5);
    for (const { perStep, fixed } of results) {
      expect(Math.abs(perStep.peak / peak(Math.sqrt(K / atContact), perStep.entrySpeed) - 1)).toBeLessThan(0.03);
      expect(Math.abs(fixed.peak / peak(Math.sqrt(K / inertiaAtCrank(start)), fixed.entrySpeed) - 1)).toBeLessThan(0.03);
    }
    expect(Math.abs((results[0]?.perStep.peak ?? 0) / (results[1]?.perStep.peak ?? 1) - 1)).toBeLessThan(0.02);
  });
});

describe('per-step end-stop inertia: step bound, backlash, reach, failed measurement', () => {
  const lockedInertia = (phi: number): number => {
    const h1 = J1 + M1 * (L1 / 2) ** 2;
    return h1 + J2 + M2 * (L1 * L1 + C2 * C2 + 2 * L1 * C2 * Math.cos(phi));
  };

  it('at the timestep DRV_STEP_TOO_COARSE admits for the LOCKED inertia the measured (smaller) inertia is floored: wn · dt stays <= 0.1 on both engines', () => {
    const phi = 0;
    const locked = lockedInertia(phi);
    const dt = 0.1 / Math.sqrt(STIFFNESS / locked);
    expect(inertiaAt(phi)).toBeLessThan(locked / 3);
    for (const engine of [reference, mujoco]) {
      const trace = engine.simulate(arm(phi, 'per_step', locked), { duration: 0.4, timestep: dt, sampleInterval: dt });
      const stats = trace.stopInertia?.['j1'];
      expect(stats?.clampedSteps).toBeGreaterThan(0);
      expect(stats?.maxOmegaDt).toBeLessThanOrEqual(0.1 + 1e-9);
      expect(stats?.minInertia).toBeGreaterThanOrEqual(100 * STIFFNESS * dt * dt * (1 - 1e-12));
      const result = contact(trace);
      expect(Math.abs(-result.exitSpeed / result.entrySpeed / restitutionOfDamping(ZETA) - 1)).toBeLessThan(0.03);
    }
  });

  it('a stop out of reach is not measured and the run equals the fixed one on both engines (same samples)', () => {
    const far = (mode: 'fixed' | 'per_step'): SimulationModel => {
      const plain = arm(0.4, mode, inertiaAt(0.4));
      return { ...plain, jointPhysics: stopPhysics((plain.jointPhysics?.limits ?? []).map((limit) => ({ ...limit, max: 5 }))) };
    };
    const short: SimulationOptions = { duration: 0.1, timestep: 1e-4, sampleInterval: 1e-3 };
    for (const engine of [reference, mujoco]) {
      const perStep = engine.simulate(far('per_step'), short);
      expect(JSON.stringify({ ...perStep, stopInertia: undefined })).toBe(JSON.stringify(engine.simulate(far('fixed'), short)));
      expect(perStep.stopInertia?.['j1']?.steps ?? 0).toBe(0);
    }
  });

  it('MuJoCo and the reference engine measure the same inertia with a backlash edge engaged (tendon limits are left out of the measurement)', () => {
    const pair = gearedPair({ ratio: 3, inertiaA: 0.04, inertiaB: 0.02, gravity: false });
    const [drive, ...rest] = pair.bodies;
    if (drive === undefined || drive.joint === null) throw new Error('fixture');
    const inertia = 0.04 + 9 * 0.27;
    const gear: SimulationModel = {
      ...pair,
      bodies: [{ ...drive, joint: { ...drive.joint, initialVelocity: 1 } }, ...rest],
      transmissions: [
        { id: 'gear', a: 'ja', b: 'jb', ratio: 3, backlash: { gap: 0.02, stiffness: 2e5, damping: 316, effectiveInertia: 0.5 } },
      ],
      jointPhysics: stopPhysics([
        {
          joint: 'ja',
          min: -10,
          max: 0.004,
          stiffness: 5000,
          damping: 2 * 0.3 * Math.sqrt(5000 * inertia),
          effectiveInertia: inertia,
          inertiaMode: 'per_step',
        },
      ]),
    };
    const options: SimulationOptions = { duration: 0.06, timestep: 1e-4, sampleInterval: 1e-4 };
    const [a, b] = [reference.simulate(gear, options), mujoco.simulate(gear, options)];
    expect(Math.max(...(a.jointPosition['ja'] ?? [])) - 0.004).toBeGreaterThan(0);
    const [ia, ib] = [a.stopInertia?.['ja']?.minInertia ?? Number.NaN, b.stopInertia?.['ja']?.minInertia ?? Number.NaN];
    expect(Math.abs(ia / ib - 1)).toBeLessThan(1e-6);
    // an engaged edge wrongly left in the measurement would inflate the largest inertia, not the smallest
    const [xa, xb] = [a.stopInertia?.['ja']?.maxInertia ?? Number.NaN, b.stopInertia?.['ja']?.maxInertia ?? Number.NaN];
    expect(Math.abs(xa / xb - 1)).toBeLessThan(1e-6);
    expect(xa).toBeLessThan(2 * inertia);
    expect(Math.abs((a.stopInertia?.['ja']?.steps ?? 0) / (b.stopInertia?.['ja']?.steps ?? 1) - 1)).toBeLessThan(0.05);
    const diff = Math.max(...(a.jointPosition['ja'] ?? []).map((value, k) => Math.abs(value - (b.jointPosition['ja']?.[k] ?? Number.NaN))));
    expect(diff).toBeLessThan(2e-3);
  });

  it('a measurement that fails (the bilateral rows lock the coordinate: zero response) keeps the stop at its start-pose values', () => {
    const stop = {
      joint: 'j',
      row: [1],
      limit: 0,
      stiffness: 7,
      damping: 3,
      perStep: { stiffness: 700, damping: 30, inertia: 100 },
      book: { entry: 'stop:j', stiffness: 700 },
    };
    const stats: Record<string, StopInertiaStats> = {};
    expect(measuredStops([stop], () => [0], 1e-3, stats)).toEqual([stop]);
    expect(measuredStops([stop], () => [Number.NaN], 1e-3, stats)).toEqual([stop]);
    expect(stats).toEqual({});
    const [measured] = measuredStops([stop], () => [0.5], 1e-3, stats);
    expect(measured?.stiffness).toBeCloseTo(700 / 2, 12);
    expect(measured?.damping).toBeCloseTo(30 / Math.sqrt(100 * 2), 12);
    expect(stats['j']).toEqual({ steps: 1, clampedSteps: 0, minInertia: 2, maxInertia: 2, maxOmegaDt: Math.sqrt(350) * 1e-3 });
  });
});

describe('a per-step stop entered inside a multi-step chunk (rollback)', () => {
  /** Shoulder j1 with a per_step stop (locked inertia 1.02) and an elbow j2 that hits its own stop at 10 rad/s and jolts the shoulder into it mid-chunk. */
  const jolt = (): SimulationModel => {
    const base = arm(0, 'per_step', 1.02, {}, 10);
    const [K2, I2] = [1e5, 0.1];
    const shoulder = base.jointPhysics?.limits[0];
    if (shoulder === undefined) throw new Error('fixture');
    return {
      ...base,
      jointPhysics: stopPhysics([
        { ...shoulder, max: 0.02, effectiveInertia: 1.02, damping: 2 * ZETA * Math.sqrt(STIFFNESS * 1.02) },
        { joint: 'j2', min: -10, max: 0.3, stiffness: K2, damping: 2 * ZETA * Math.sqrt(K2 * I2), effectiveInertia: I2 },
      ]),
    };
  };
  const initial = (): SimulationModel => {
    const model = jolt();
    const bodies = model.bodies.map((entry) =>
      entry.joint?.id === 'j1' ? { ...entry, joint: { ...entry.joint, initialVelocity: 0 } } : entry,
    );
    return { ...model, bodies };
  };

  it('the reference peak penetration of the shoulder does not depend on the sample interval (the chunk is redone measured), and matches MuJoCo', () => {
    const peakAt = (engine: PhysicsEngine, sampleInterval: number): number =>
      engine.simulate(initial(), { duration: 0.2, timestep: 1e-4, sampleInterval, energy: true }).stops?.['j1']?.peakPenetration ??
      Number.NaN;
    const fine = peakAt(reference, 1e-4);
    expect(fine).toBeGreaterThan(0.01);
    expect(Math.abs(peakAt(reference, 0.02) / fine - 1)).toBeLessThan(1e-6);
    expect(Math.abs(peakAt(mujoco, 0.02) / fine - 1)).toBeLessThan(0.02);
  }, 120_000);
});
