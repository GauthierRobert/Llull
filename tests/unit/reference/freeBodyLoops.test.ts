/** Loops through a free 6-DOF body on the reference engine: closed forms (pendulum on a ball / hinge loop) and agreement with MuJoCo's equality constraints. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PhysicsEngine, SimulationModel, SimulationOptions, SimulationTrace } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { stopPhysics } from './contactFixtures';
import { body, joint, model, rk4Pendulum } from './modelFixtures';

type V = readonly [number, number, number];
let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();
const G = 9.81;

/** Rigid body of 2 kg whose centre of mass hangs 1 m under a world pin, spinning at `angular` about the pin (its COM velocity is angular x r). */
function pinned(kind: 'spherical' | 'revolute', angular: V, inertia: SimulationModel['bodies'][number]['inertia']): SimulationModel {
  const linear: V = [-angular[1], angular[0], 0]; // angular x [0, 0, -1]
  return {
    ...model([body('f', { joint: null, mass: 2, centerOfMass: [0, 0, -1], inertia, initialTwist: { linear, angular } })], {
      bodyStates: ['f'],
    }),
    loops: [{ id: 'pin', kind, bodyA: 'world', bodyB: 'f', anchor: [0, 0, 0], axis: [0, 1, 0], halfSpan: 0.05 }],
  };
}

function gap(a: SimulationTrace, b: SimulationTrace, id: string): { position: number; samples: number } {
  let position = 0;
  a.bodyPosition[id]?.forEach((p, k) => {
    const o = b.bodyPosition[id]?.[k] ?? [Number.NaN, 0, 0];
    position = Math.max(position, Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]));
  });
  return { position, samples: a.times.length };
}
const angleAbout = (q: readonly number[] | undefined): number => 2 * Math.atan2(q?.[2] ?? 0, q?.[0] ?? 1);

describe('loop through a free body: closed forms', () => {
  const options: SimulationOptions = { duration: 3, timestep: 1e-3, sampleInterval: 0.05 };
  const k = (2 * G * 1) / (0.08 + 2 * 1);
  const exact = rk4Pendulum(k, 3 / 1, 3);

  it.each(['spherical', 'revolute'] as const)(
    'a free body on a %s pin swings as the compound pendulum (angle 1e-7 rad)',
    (kind) => {
      const trace = reference.simulate(pinned(kind, [0, 3, 0], [0.05, 0.08, 0.06, 0, 0, 0]), options);
      expect(angleAbout(trace.bodyOrientation['f']?.at(-1))).toBeCloseTo(exact.angle, 7);
      expect(trace.bodyVelocity?.['f']?.angular.at(-1)?.[1]).toBeCloseTo(exact.rate, 6);
      const end = trace.bodyPosition['f']?.at(-1) ?? [];
      expect(end[0]).toBeCloseTo(-Math.sin(exact.angle), 6);
      expect(end[2]).toBeCloseTo(-Math.cos(exact.angle), 6);
      expect(trace.loopResidual ?? 1).toBeLessThan(1e-11);
    },
    120_000,
  );

  it('the small-swing period is 2 pi sqrt((I + m L^2) / (m g L)): the angle crosses zero there', () => {
    const small = pinned('spherical', [0, 0.05, 0], [0.05, 0.08, 0.06, 0, 0, 0]);
    const period = 2 * Math.PI * Math.sqrt(2.08 / (2 * G));
    const trace = reference.simulate(small, { duration: period, timestep: 1e-3, sampleInterval: period / 4 });
    // after a quarter period the swing is at its extreme, after a half at 0 again, after a full one at 0 with the start rate
    expect(trace.bodyVelocity?.['f']?.angular.at(-1)?.[1]).toBeCloseTo(0.05, 4);
    expect(Math.abs(angleAbout(trace.bodyOrientation['f']?.at(-1)))).toBeLessThan(3e-5);
  }, 120_000);

  it('sampling every step or every 50 steps gives the same trajectory (the chart rollback is exact)', () => {
    const m = pinned('spherical', [0.4, 1.5, 0.3], [0.05, 0.08, 0.06, 0, 0, 0]);
    const dense = reference.simulate(m, { duration: 1, timestep: 1e-3, sampleInterval: 1e-3 });
    const sparse = reference.simulate(m, { duration: 1, timestep: 1e-3, sampleInterval: 0.05 });
    expect(
      gap(sparse, { ...dense, bodyPosition: { f: (dense.bodyPosition['f'] ?? []).filter((_, i) => i % 50 === 0) } }, 'f').position,
    ).toBeLessThan(1e-9);
  }, 120_000);
});

describe('loop through a free body: MuJoCo', () => {
  it('a rigid body on a ball pin with an off-plane spin (a spherical pendulum): within 5e-5 m over 3 s, loop closed to 1e-11', () => {
    const m = pinned('spherical', [0.4, 1.5, 0.3], [0.05, 0.08, 0.06, 0, 0, 0]);
    const options = { duration: 3, timestep: 1e-3, sampleInterval: 0.05 } as const;
    const ours = reference.simulate(m, options);
    const theirs = mujoco.simulate(m, options);
    expect(gap(ours, theirs, 'f').position).toBeLessThan(5e-5);
    expect(ours.loopResidual ?? 1).toBeLessThan(1e-11);
  }, 120_000);

  /** Floating base (3 kg) with two hinged legs whose feet are pinned to the world at x = +-0.15: a four-bar with a free coupler. */
  function walker(): SimulationModel {
    const leg = (id: string, x: number, foot: number, mass: number): SimulationModel['bodies'][number] =>
      body(id, {
        parentId: 'base',
        mass,
        centerOfMass: [(x + foot) / 2, mass > 0.5 ? 0.04 : 0, -0.25],
        inertia: [0.01, 0.01, 0.002, 0, 0, 0],
        joint: joint(`${id}_hip`, { anchor: [x, 0, 0], axis: [0, 1, 0] }),
      });
    const base = body('base', {
      joint: null,
      mass: 3,
      centerOfMass: [0, 0, 0],
      inertia: [0.02, 0.03, 0.04, 0, 0, 0],
      initialTwist: { linear: [0, -0.3, 0], angular: [0.6, 0, 0] },
    });
    return {
      ...model([base, leg('l1', -0.2, -0.15, 0.5), leg('l2', 0.2, 0.15, 1)], { bodyStates: ['base', 'l1', 'l2'] }),
      loops: [
        { id: 'f1', kind: 'spherical', bodyA: 'world', bodyB: 'l1', anchor: [-0.15, 0, -0.5], axis: [0, 1, 0], halfSpan: 0.05 },
        { id: 'f2', kind: 'spherical', bodyA: 'world', bodyB: 'l2', anchor: [0.15, 0, -0.5], axis: [0, 1, 0], halfSpan: 0.05 },
      ],
    };
  }
  it('a floating base with two legs pinned at the feet', () => {
    const options = { duration: 2, timestep: 1e-3, sampleInterval: 0.05, reactions: true } as const;
    const ours = reference.simulate(walker(), options);
    const theirs = mujoco.simulate(walker(), options);
    const end = ours.bodyPosition['base']?.at(-1) ?? [0, 0, 0];
    expect(Math.hypot(...end)).toBeGreaterThan(0.05); // it really moves (6 cm), the comparison is not a rest state
    for (const id of ['base', 'l1', 'l2']) expect(gap(ours, theirs, id).position, id).toBeLessThan(1e-4);
    for (const hip of ['l1_hip', 'l2_hip']) {
      const worst = Math.max(
        ...(ours.jointPosition[hip] ?? []).map((v, k) => Math.abs(v - (theirs.jointPosition[hip]?.[k] ?? Number.NaN))),
      );
      expect(worst, hip).toBeLessThan(2e-4);
    }
    expect(ours.loopResidual ?? 1).toBeLessThan(1e-11);
  }, 120_000);

  it('two free bodies joined by a ball pin, one pinned to the world, swing as a double pendulum (MuJoCo within 1e-4 m)', () => {
    const rod = (id: string, z: number, speed: number, spin: number): SimulationModel['bodies'][number] =>
      body(id, {
        joint: null,
        mass: 1,
        centerOfMass: [0, 0, z],
        inertia: [0.02, 0.02, 0.005, 0, 0, 0],
        initialTwist: { linear: [speed, 0, 0], angular: [0, spin, 0] },
      });
    const m: SimulationModel = {
      ...model([rod('r1', -0.5, -0.5, 1), rod('r2', -1.5, -1, 0)], { bodyStates: ['r1', 'r2'] }),
      loops: [
        { id: 'top', kind: 'spherical', bodyA: 'world', bodyB: 'r1', anchor: [0, 0, 0], axis: [0, 1, 0], halfSpan: 0.05 },
        { id: 'knee', kind: 'spherical', bodyA: 'r1', bodyB: 'r2', anchor: [0, 0, -1], axis: [0, 1, 0], halfSpan: 0.05 },
      ],
    };
    const options = { duration: 2, timestep: 1e-3, sampleInterval: 0.05 } as const;
    const ours = reference.simulate(m, options);
    const theirs = mujoco.simulate(m, options);
    expect(Math.max(...(ours.bodyPosition['r2'] ?? []).map((p) => Math.abs(p[0])))).toBeGreaterThan(0.3); // it really swings
    for (const id of ['r1', 'r2']) expect(gap(ours, theirs, id).position, id).toBeLessThan(1e-4);
    expect(ours.loopResidual ?? 1).toBeLessThan(1e-11);
  }, 120_000);

  it('a per-step stop that rolls a chunk back mid-run leaves the chart intact: sampling every step equals every 50 steps (1e-9 m)', () => {
    const m: SimulationModel = {
      ...walker(),
      jointPhysics: stopPhysics([
        { joint: 'l1_hip', min: -0.002, max: 0.002, stiffness: 50, damping: 0.5, effectiveInertia: 0.05, inertiaMode: 'per_step' },
      ]),
    };
    const dense = reference.simulate(m, { duration: 1, timestep: 1e-3, sampleInterval: 1e-3 });
    const sparse = reference.simulate(m, { duration: 1, timestep: 1e-3, sampleInterval: 0.05 });
    const every = (id: string): SimulationTrace['bodyPosition'] => ({
      [id]: (dense.bodyPosition[id] ?? []).filter((_, i) => i % 50 === 0),
    });
    for (const id of ['base', 'l1']) expect(gap(sparse, { ...dense, bodyPosition: every(id) }, id).position, id).toBeLessThan(1e-9);
  }, 120_000);

  it('the loop force on a free body at rest under its pin is its weight (reactions)', () => {
    const m = pinned('spherical', [0, 0, 0], [0.05, 0.08, 0.06, 0, 0, 0]);
    const trace = reference.simulate(m, { duration: 0.2, timestep: 1e-3, sampleInterval: 0.1, reactions: true });
    const force = trace.loopForce?.['pin']?.at(-1) ?? [Number.NaN, 0, 0];
    expect(Math.abs(force[2])).toBeCloseTo(2 * G, 6);
    expect(Math.hypot(force[0], force[1])).toBeLessThan(1e-9);
  }, 120_000);

  it('keeps the loops closed to 1e-10 m over 20 s of a swinging floating base', () => {
    const trace = reference.simulate(walker(), { duration: 20, timestep: 2e-3, sampleInterval: 0.1 });
    expect(trace.loopResidual ?? 1).toBeLessThan(1e-10);
  }, 120_000);
});
