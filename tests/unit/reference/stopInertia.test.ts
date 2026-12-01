/** DRV-M3 per-step end-stop inertia (spec 23, 13.45): closed form on a two-link arm at two configurations, MuJoCo vs the reference engine, default bit identity. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationBody, SimulationModel, SimulationOptions } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { restitutionOfDamping } from '@lib/stopRestitution';
import { stopPhysics } from './contactFixtures';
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
