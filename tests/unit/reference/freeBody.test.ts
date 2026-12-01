/** Free 6-DOF bodies in the reference engine: conservation laws, closed forms, and agreement with MuJoCo's free joint. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { stopPhysics } from './contactFixtures';
import { body, joint, model } from './modelFixtures';

type V = readonly [number, number, number];
let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();
const last = <T>(values: readonly T[] | undefined): T => {
  const value = values?.[values.length - 1];
  if (value === undefined) throw new Error('empty series');
  return value;
};
const norm = (v: V): number => Math.hypot(v[0], v[1], v[2]);

/** Angle (rad) of the relative rotation between two unit quaternions [w, x, y, z]. */
function quaternionGap(a: readonly number[], b: readonly number[]): number {
  const [aw = 1, ax = 0, ay = 0, az = 0] = a;
  const [bw = 1, bx = 0, by = 0, bz = 0] = b;
  const w = aw * bw + ax * bx + ay * by + az * bz;
  const x = aw * bx - ax * bw - ay * bz + az * by;
  const y = aw * by + ax * bz - ay * bw - az * bx;
  const z = aw * bz - ax * by + ay * bx - az * bw;
  return 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w));
}

function worstGap(a: SimulationTrace, b: SimulationTrace, id: string): { position: number; angle: number } {
  let position = 0;
  let angle = 0;
  a.bodyPosition[id]?.forEach((p, k) => {
    const other = b.bodyPosition[id]?.[k] ?? [Number.NaN, 0, 0];
    position = Math.max(position, Math.hypot(p[0] - other[0], p[1] - other[1], p[2] - other[2]));
    angle = Math.max(angle, quaternionGap(a.bodyOrientation[id]?.[k] ?? [], b.bodyOrientation[id]?.[k] ?? []));
  });
  return { position, angle };
}

/** Free rigid body with principal inertia (1, 2, 3) kg·m² spinning mostly about the intermediate axis: it tumbles (Dzhanibekov). */
const tumbler = (): SimulationModel =>
  model(
    [
      body('t', {
        joint: null,
        centerOfMass: [0, 0, 0],
        inertia: [1, 2, 3, 0, 0, 0],
        initialTwist: { linear: [0.3, 0, 0], angular: [0.05, 4, 0.05] },
      }),
    ],
    { gravity: [0, 0, 0], bodyStates: ['t'] },
  );

describe('free body: torque-free tumbling', () => {
  const options = { duration: 6, timestep: 1e-3, sampleInterval: 0.05, energy: true } as const;
  const trace = reference.simulate(tumbler(), options);

  it('conserves kinetic energy and the angular momentum vector', () => {
    const kinetic = trace.energy?.kinetic ?? [];
    const first = kinetic[0] ?? Number.NaN;
    expect(Math.max(...kinetic.map((k) => Math.abs(k - first))) / first).toBeLessThan(1e-8);
    const inertia = [1, 2, 3];
    const momenta = (trace.bodyVelocity?.['t']?.angular ?? []).map((w, k) => {
      const q = trace.bodyOrientation['t']?.[k] ?? [1, 0, 0, 0];
      // L_world = R I Rᵀ w, with R from the quaternion
      const [qw, qx, qy, qz] = q;
      const R = [
        1 - 2 * (qy * qy + qz * qz),
        2 * (qx * qy - qz * qw),
        2 * (qx * qz + qy * qw),
        2 * (qx * qy + qz * qw),
        1 - 2 * (qx * qx + qz * qz),
        2 * (qy * qz - qx * qw),
        2 * (qx * qz - qy * qw),
        2 * (qy * qz + qx * qw),
        1 - 2 * (qx * qx + qy * qy),
      ] as const;
      const body = [0, 1, 2].map((i) => (R[i] ?? 0) * w[0] + (R[3 + i] ?? 0) * w[1] + (R[6 + i] ?? 0) * w[2]);
      return [0, 1, 2].map(
        (i) =>
          (R[3 * i] ?? 0) * (inertia[0] ?? 0) * (body[0] ?? 0) +
          (R[3 * i + 1] ?? 0) * (inertia[1] ?? 0) * (body[1] ?? 0) +
          (R[3 * i + 2] ?? 0) * (inertia[2] ?? 0) * (body[2] ?? 0),
      ) as unknown as V;
    });
    const l0 = momenta[0] ?? ([0, 0, 0] as const);
    for (const l of momenta) expect(Math.hypot(l[0] - l0[0], l[1] - l0[1], l[2] - l0[2]) / norm(l0)).toBeLessThan(1e-8);
  });

  it('drifts at constant velocity (no force) and really tumbles', () => {
    const p = last(trace.bodyPosition['t']);
    expect(p[0]).toBeCloseTo(0.3 * 6, 9);
    const q = trace.bodyOrientation['t'] ?? [];
    const flips = q.filter((value) => (value[0] ?? 1) < 0.3).length;
    expect(flips).toBeGreaterThan(0);
  });

  it('agrees with MuJoCo over the run (pose and twist)', () => {
    const other = mujoco.simulate(tumbler(), { ...options, timestep: 1e-4 });
    const fine = reference.simulate(tumbler(), { ...options, timestep: 1e-4 });
    const gap = worstGap(fine, other, 't');
    expect(gap.position).toBeLessThan(1e-11);
    expect(gap.angle).toBeLessThan(2e-8);
  });
});

describe('free body: projectile', () => {
  const drag = 0.4;
  const shot = (withDrag: boolean): SimulationModel =>
    model([body('ball', { joint: null, centerOfMass: [0, 0, 1], mass: 2, initialTwist: { linear: [20, 0, 15], angular: [0, 0, 0] } })], {
      bodyStates: ['ball'],
      loads: (state) => {
        const v = state.bodies?.['ball']?.linearVelocity ?? [0, 0, 0];
        const speed = norm(v);
        return {
          jointForces: {},
          bodyForces: withDrag ? { ball: [-drag * speed * v[0], -drag * speed * v[1], -drag * speed * v[2]] } : {},
        };
      },
    });
  const options = { duration: 2, timestep: 1e-3, sampleInterval: 0.1 };

  it('without drag follows the parabola x = x0 + v t, z = z0 + vz t - g t^2 / 2 to 1e-9', () => {
    const trace = reference.simulate(shot(false), options);
    const p = last(trace.bodyPosition['ball']);
    expect(p[0]).toBeCloseTo(40, 9);
    expect(p[2]).toBeCloseTo(1 + 30 - 0.5 * 9.81 * 4, 9);
  });

  it('with quadratic drag agrees with MuJoCo within 1e-3 m', () => {
    const a = reference.simulate(shot(true), { ...options, timestep: 1e-4 });
    const b = mujoco.simulate(shot(true), { ...options, timestep: 1e-4 });
    expect(worstGap(a, b, 'ball').position).toBeLessThan(3e-6);
    expect(last(a.bodyPosition['ball'])[0]).toBeLessThan(40);
  });
});

describe('free base with a pendulum child', () => {
  const rig = (): SimulationModel =>
    model(
      [
        body('base', {
          joint: null,
          mass: 3,
          centerOfMass: [0, 0, 0],
          inertia: [0.2, 0.3, 0.4, 0, 0, 0],
          initialTwist: { linear: [0, 0.5, 2], angular: [0.3, 0, 0.8] },
        }),
        body('arm', {
          parentId: 'base',
          mass: 1,
          centerOfMass: [0.5, 0, 0],
          inertia: [0.01, 0.05, 0.05, 0, 0, 0],
          joint: joint('hinge', { anchor: [0, 0, 0], axis: [0, 1, 0], initialVelocity: 2 }),
        }),
      ],
      { bodyStates: ['base', 'arm'] },
    );
  const options = { duration: 2, timestep: 1e-4, sampleInterval: 0.05, energy: true } as const;

  it('keeps the system centre of mass on a parabola, conserves energy and agrees with MuJoCo', () => {
    const a = reference.simulate(rig(), options);
    const b = mujoco.simulate(rig(), options);
    const centre = (k: number): V => {
      const pb = a.bodyPosition['base']?.[k] ?? [0, 0, 0];
      const pa = a.bodyPosition['arm']?.[k] ?? [0, 0, 0];
      return [(3 * pb[0] + pa[0]) / 4, (3 * pb[1] + pa[1]) / 4, (3 * pb[2] + pa[2]) / 4];
    };
    const k = a.times.length - 1;
    const c0 = centre(0);
    const t = last(a.times);
    // com of the system: base com 0, arm com 0.5 from it
    const expectedX = c0[0];
    expect(centre(k)[0]).toBeCloseTo(expectedX, 7);
    const vz = (3 * (a.bodyVelocity?.['base']?.linear[0]?.[2] ?? Number.NaN) + (a.bodyVelocity?.['arm']?.linear[0]?.[2] ?? Number.NaN)) / 4;
    expect(centre(k)[2]).toBeCloseTo(c0[2] + vz * t - 0.5 * 9.81 * t * t, 7);
    const total = (a.energy?.kinetic ?? []).map((value, i) => value + (a.energy?.potential[i] ?? Number.NaN));
    expect(Math.max(...total.map((value) => Math.abs(value - (total[0] ?? 0)))) / (total[0] ?? 1)).toBeLessThan(1e-11);
    expect(worstGap(a, b, 'base').position).toBeLessThan(3e-12);
    expect(worstGap(a, b, 'arm').position).toBeLessThan(1e-11);
    expect(worstGap(a, b, 'arm').angle).toBeLessThan(1e-11);
    expect(Object.keys(a.jointPosition)).toEqual(['hinge']);
  });
});

describe('free base with a stopped and frictional child joint', () => {
  const stopped = (): SimulationModel => ({
    ...model(
      [
        body('base', {
          joint: null,
          mass: 3,
          centerOfMass: [0, 0, 0],
          inertia: [0.2, 0.3, 0.4, 0, 0, 0],
          initialTwist: { linear: [0, 0, 1], angular: [0, 0.2, 0] },
        }),
        body('arm', {
          parentId: 'base',
          mass: 1,
          centerOfMass: [0.5, 0, 0],
          inertia: [0.01, 0.05, 0.05, 0, 0, 0],
          joint: joint('hinge', { axis: [0, 1, 0], initialVelocity: 3, friction: 0.05 }),
        }),
      ],
      { bodyStates: ['base'] },
    ),
    jointPhysics: stopPhysics([{ joint: 'hinge', min: -0.4, max: 0.4, stiffness: 5000, damping: 20, effectiveInertia: 0.1 }]),
  });

  it('hits the stop on the moving base and agrees with MuJoCo', () => {
    const options = { duration: 1, timestep: 1e-4, sampleInterval: 0.01 };
    const a = reference.simulate(stopped(), options);
    const b = mujoco.simulate(stopped(), options);
    const angle = a.jointPosition['hinge'] ?? [];
    expect(Math.max(...angle)).toBeGreaterThan(0.39);
    let worst = 0;
    angle.forEach((value, k) => {
      worst = Math.max(worst, Math.abs(value - (b.jointPosition['hinge']?.[k] ?? Number.NaN)));
    });
    expect(worst).toBeLessThan(5e-3);
    expect(worstGap(a, b, 'base').position).toBeLessThan(1e-3);
  });

  it('reports no reaction series for the six bookkeeping coordinates of the free body', () => {
    const trace = reference.simulate(stopped(), { duration: 0.05, timestep: 1e-3, sampleInterval: 0.01, reactions: true });
    expect(Object.keys(trace.jointReaction ?? {})).toEqual(['hinge']);
    expect(Object.keys(trace.reactionPeaks ?? {})).toEqual(['hinge']);
  });
});

describe('chunking invariance (free bodies)', () => {
  const spinning = (inertiaMode: 'fixed' | 'per_step'): SimulationModel => ({
    ...model(
      [
        body('base', {
          joint: null,
          mass: 3,
          centerOfMass: [0, 0, 0],
          inertia: [0.2, 0.3, 0.4, 0, 0, 0],
          initialTwist: { linear: [0, 0, 1], angular: [3, 8, 5] },
        }),
        body('arm', {
          parentId: 'base',
          mass: 1,
          centerOfMass: [0.5, 0, 0],
          inertia: [0.01, 0.05, 0.05, 0, 0, 0],
          joint: joint('hinge', { axis: [0, 1, 0] }),
        }),
      ],
      { bodyStates: ['base'], loads: (state) => ({ jointForces: state.time >= 0.03 ? { hinge: 2000 } : {}, bodyForces: {} }) },
    ),
    jointPhysics: stopPhysics([{ joint: 'hinge', min: -0.4, max: 0.4, stiffness: 5000, damping: 20, effectiveInertia: 0.1, inertiaMode }]),
  });
  const fixtures: [string, SimulationModel][] = [
    ['tumbler', tumbler()],
    ['per_step stop on a spinning base, rolled back mid-chunk', spinning('per_step')],
    ['fixed stop on a spinning base', spinning('fixed')],
  ];

  it.each(fixtures)('%s: sampling every k steps equals sampling every step', (_name, m) => {
    const dt = 1e-3;
    const single = reference.simulate(m, { duration: 0.1, timestep: dt, sampleInterval: dt });
    const chunked = reference.simulate(m, { duration: 0.1, timestep: dt, sampleInterval: 50 * dt });
    const every = (series: readonly unknown[] | undefined): unknown[] => (series ?? []).filter((_, k) => k % 50 === 0);
    const a = every(single.bodyPosition['base']) as V[];
    const b = chunked.bodyPosition['base'] ?? [];
    a.forEach((p, k) =>
      expect(norm([p[0] - (b[k]?.[0] ?? Number.NaN), p[1] - (b[k]?.[1] ?? Number.NaN), p[2] - (b[k]?.[2] ?? Number.NaN)])).toBeLessThan(
        1e-9,
      ),
    );
    const qa = every(single.bodyOrientation['base']) as number[][];
    qa.forEach((q, k) => expect(quaternionGap(q, chunked.bodyOrientation['base']?.[k] ?? [])).toBeLessThan(1e-8));
  });
});

describe('free body: refusals and the session', () => {
  it('refuses a free body under another body and a loop through a free body, by name', () => {
    const hung = model([body('a'), body('f', { parentId: 'a', joint: null })]);
    expect(() => reference.simulate(hung, { duration: 0.01, timestep: 1e-3, sampleInterval: 1e-3 })).toThrow(
      /free body 'f' hangs from 'a'/,
    );
    const looped: SimulationModel = {
      ...model([body('f', { joint: null }), body('g')]),
      loops: [{ id: 'l', kind: 'spherical', bodyA: 'f', bodyB: 'g', anchor: [0, 0, 0], axis: [0, 0, 1], halfSpan: 0.01 }],
    };
    expect(() => reference.simulate(looped, { duration: 0.01, timestep: 1e-3, sampleInterval: 1e-3 })).toThrow(/belongs to a free body/);
  });

  it('refuses a massless free body and a non-finite initial twist instead of returning NaN', () => {
    const run = (m: SimulationModel): SimulationTrace => reference.simulate(m, { duration: 0.01, timestep: 1e-3, sampleInterval: 1e-3 });
    expect(() => run(model([body('f', { joint: null, mass: 0 })]))).toThrow(/not positive definite/);
    const nan = model([body('f', { joint: null, initialTwist: { linear: [Number.NaN, 0, 0], angular: [0, 0, 0] } })]);
    expect(() => run(nan)).toThrow();
  });

  it('a session takes body forces and moments between steps', () => {
    const session = reference.session?.(
      model([body('f', { joint: null, mass: 2, centerOfMass: [0, 0, 0], inertia: [1, 1, 1, 0, 0, 0] })], {
        gravity: [0, 0, 0],
        bodyStates: ['f'],
      }),
      1e-3,
    );
    if (session === undefined) throw new Error('no session');
    session.advance(1, { bodyForces: { f: [4, 0, 0] }, bodyMoments: { f: [0, 0, 2] } });
    const state = session.state().bodies?.['f'];
    expect(state?.linearVelocity[0]).toBeCloseTo(2, 6);
    expect(state?.angularVelocity[2]).toBeCloseTo(2, 6);
    session.dispose();
  });
});
