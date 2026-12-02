/** DRV-M3 per-step inertia of a backlash edge (spec 23, 13.48): a gear whose reflected inertia changes with the configuration, closed form, both engines, default bit identity. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationBody, SimulationModel, SimulationOptions } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { body, joint, model } from './modelFixtures';

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();

const [M1, L1, J1, M2, C2, J2] = [2, 0.6, 0.02, 1, 0.3, 0.01];
const [RATIO, INERTIA_A, GAP, STIFFNESS, ZETA, INPUT_SPEED] = [2, 4, 0.5, 8000, 0.2, 0.4];
const PHI = 0.4;

/** I of the output shoulder `jb` with a free elbow whose link-2 COM sits at angle `phi` from link 1: M11 - M12² / M22. */
function shoulderInertia(phi: number): number {
  const m11 = J1 + M1 * (L1 / 2) ** 2 + J2 + M2 * (L1 * L1 + C2 * C2 + 2 * L1 * C2 * Math.cos(phi));
  const m12 = J2 + M2 * (C2 * C2 + L1 * C2 * Math.cos(phi));
  return m11 - (m12 * m12) / (J2 + M2 * C2 * C2);
}
/** I of the gear edge: 1 / (r² / I_a + 1 / I_b), e = (r, -1) on (q_a, q_b). */
const edgeInertia = (phi: number): number => 1 / ((RATIO * RATIO) / INERTIA_A + 1 / shoulderInertia(phi));

/** Peak penetration of a one-sided damped edge (d'' = -wn² d - 2 ζ wn d', entry speed v). */
const peak = (wn: number, speed: number): number => {
  const root = Math.sqrt(1 - ZETA * ZETA);
  return (speed / wn) * Math.exp((-ZETA / root) * Math.atan(root / ZETA));
};

/** Input hinge `ja` coasting at INPUT_SPEED, geared (backlash GAP) to the shoulder `jb` of a two-link arm whose elbow `je` swings at `elbowSpeed`. */
function geared(mode: 'absent' | 'fixed' | 'per_step', elbowSpeed: number, phi = PHI): SimulationModel {
  const scalar = (value: number): SimulationBody['inertia'] => [value, value, value, 0, 0, 0];
  const base = model(
    [
      body('drive', { mass: 1, centerOfMass: [0, 0, 0], inertia: scalar(INERTIA_A), joint: joint('ja', { initialVelocity: INPUT_SPEED }) }),
      body('l1', { mass: M1, centerOfMass: [L1 / 2, 0, 0], inertia: scalar(J1), joint: joint('jb') }),
      body('l2', {
        parentId: 'l1',
        mass: M2,
        centerOfMass: [L1 + C2 * Math.cos(phi), 0, C2 * Math.sin(phi)],
        inertia: scalar(J2),
        joint: joint('je', { anchor: [L1, 0, 0], initialVelocity: elbowSpeed }),
      }),
    ],
    { gravity: [0, 0, 0] },
  );
  const inertia = edgeInertia(phi);
  return {
    ...base,
    transmissions: [
      {
        id: 'gear',
        a: 'ja',
        b: 'jb',
        ratio: RATIO,
        backlash: {
          gap: GAP,
          stiffness: STIFFNESS,
          damping: 2 * ZETA * Math.sqrt(STIFFNESS * inertia),
          effectiveInertia: inertia,
          ...(mode === 'absent' ? {} : { inertiaMode: mode }),
        },
      },
    ],
  };
}

const options: SimulationOptions = { duration: 0.4, timestep: 1e-4, sampleInterval: 1e-4 };
type Trace = ReturnType<PhysicsEngine['simulate']>;

/** The edge at +GAP/2: entry sample, elbow there, entry speed of L = r q_a - q_b, peak penetration. */
function contact(trace: Trace): { entrySpeed: number; elbow: number; peak: number } {
  const [qa, qb] = [trace.jointPosition['ja'] ?? [], trace.jointPosition['jb'] ?? []];
  const length = qa.map((value, k) => RATIO * value - (qb[k] ?? 0));
  const entry = length.findIndex((value) => value >= GAP / 2);
  const speed = (k: number): number => RATIO * (trace.jointVelocity['ja']?.[k] ?? 0) - (trace.jointVelocity['jb']?.[k] ?? 0);
  return { entrySpeed: speed(entry), elbow: trace.jointPosition['je']?.[entry] ?? Number.NaN, peak: Math.max(...length) - GAP / 2 };
}

const SCENARIOS = [
  [0, 0],
  [PHI, -2],
] as const;

/** One simulation per engine, mode and scenario, shared by the tests below. */
const cache = new Map<string, Trace>();
function run(engine: 'reference' | 'MuJoCo', mode: 'absent' | 'fixed' | 'per_step', elbowSpeed: number, phi = PHI): Trace {
  const key = `${engine}/${mode}/${elbowSpeed}/${phi}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const trace = (engine === 'reference' ? reference : mujoco).simulate(geared(mode, elbowSpeed, phi), options);
  cache.set(key, trace);
  return trace;
}

describe('per-step backlash inertia (DRV-M3, 13.48)', () => {
  it('the edge inertia at contact of the swinging elbow is 40 % above its start-pose value', () => {
    expect(edgeInertia(PHI + 0.6) / edgeInertia(PHI)).toBeGreaterThan(1.4);
  });

  for (const name of ['reference', 'MuJoCo'] as const) {
    it(`${name}: per_step peak penetration is v / wn · f(zeta) with wn = sqrt(K / I(q at contact)), I = 1 / (r² / I_a + 1 / I_b); fixed keeps wn = sqrt(K / I0)`, () => {
      const rows = SCENARIOS.map(([phi, elbowSpeed]) => {
        const perStep = contact(run(name, 'per_step', elbowSpeed, phi));
        const fixed = contact(run(name, 'fixed', elbowSpeed, phi));
        return { phi, perStep, fixed, atContact: edgeInertia(phi - perStep.elbow) };
      });
      for (const row of rows) {
        const specified = peak(Math.sqrt(STIFFNESS / row.atContact), row.perStep.entrySpeed);
        expect(Math.abs(row.perStep.peak / specified - 1)).toBeLessThan(0.02);
        expect(Math.abs(row.fixed.peak / peak(Math.sqrt(STIFFNESS / edgeInertia(row.phi)), row.fixed.entrySpeed) - 1)).toBeLessThan(0.02);
      }
      const swung = rows[1];
      const wanted = peak(Math.sqrt(STIFFNESS / (swung?.atContact ?? 1)), swung?.perStep.entrySpeed ?? 0);
      expect(Math.abs((swung?.fixed.peak ?? 0) / wanted - 1)).toBeGreaterThan(0.08);
      expect(Math.abs((rows[0]?.fixed.peak ?? 0) / (rows[0]?.perStep.peak ?? 1) - 1)).toBeLessThan(0.01);
    }, 120_000);

    it(`${name}: data.stopInertia reports the gear edge`, () => {
      const stats = run(name, 'per_step', -2).stopInertia?.['gear'];
      expect(stats?.steps).toBeGreaterThan(0);
      expect(stats?.minInertia).toBeGreaterThanOrEqual(100 * STIFFNESS * 1e-8 - 1e-12);
      expect(stats?.maxOmegaDt).toBeLessThanOrEqual(0.1 + 1e-9);
      expect(run(name, 'fixed', -2).stopInertia).toBeUndefined();
    }, 120_000);
  }

  it('MuJoCo and the reference engine agree on the edge with per_step inertia while the elbow swings', () => {
    const [a, b] = [contact(run('reference', 'per_step', -2)), contact(run('MuJoCo', 'per_step', -2))];
    expect(Math.abs(a.peak / b.peak - 1)).toBeLessThan(0.03);
    expect(Math.abs(a.entrySpeed / b.entrySpeed - 1)).toBeLessThan(0.01);
  }, 120_000);

  it('a backlash with inertiaMode "fixed" and one without give the same trace on both engines (the explicit mode does not change the fixed path)', () => {
    for (const name of ['reference', 'MuJoCo'] as const) {
      expect(JSON.stringify(run(name, 'fixed', -2))).toBe(JSON.stringify(run(name, 'absent', -2)));
    }
  }, 120_000);
});
