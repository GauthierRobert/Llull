/** 13 FLT-D53: the mixer, trim_flight and linearize_flight use each rotor's thrust axis at its CURRENT servo angle. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import type { FlightMetrics } from '@dynamics/flight/flightMetrics';
import { mixerAt, type ControllerRuntime } from '@dynamics/flight/controller';
import { effectiveness, pseudoInverse } from '@dynamics/flight/mixer';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp } from '../../helpers/expectNoOp';
import { flightData, G, quadDrone, step } from './flightFixture';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const HUBS: Record<string, [number, number]> = { r1: [180, -180], r2: [-180, 180], r3: [180, 180], r4: [-180, -180] };

/** The reference quad with every rotor canted outward by `deg` about its tangent axis (servo ±40°): horizontal thrusts cancel, vertical = T cos θ. */
function cantedQuad(deg: number, controller: Record<string, unknown> = {}, durationS = 4): CadDocument {
  let doc = quadDrone();
  for (const [id, [x, y]] of Object.entries(HUBS))
    doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: [-y, x, 0], minDeg: -40, maxDeg: 40, initialDeg: deg }).doc;
  doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc', ...controller }).doc;
  return step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', id: 's', durationS }).doc;
}

const metrics = (doc: CadDocument): FlightMetrics => flightData(doc, 'run_flight', { scenario: 's' }) as unknown as FlightMetrics;

/** The mixer a θ = 0 controller would fly: the pseudo-inverse of the untilted quad, given explicitly. */
function untiltedMixer(): number[][] {
  const rotors = Object.entries(HUBS).map(([id, [x, y]]) => ({
    arm: [x / 1000, y / 1000, 0] as [number, number, number],
    axis: [0, 0, 1] as [number, number, number],
    spin: id === 'r1' || id === 'r2' ? 1 : -1,
    torquePerThrust: (0.0466 * 0.254) / (2 * Math.PI * 0.1158),
  }));
  return (pseudoInverse(effectiveness(rotors, [0, 0, 1])) ?? []).map((row) => [...row]);
}

describe('mixer awareness of the tilt angle', () => {
  const THETA = 25;

  it('a quad hovering with its rotors canted 25° holds altitude; the θ = 0 mixer sinks by the cos θ shortfall', () => {
    const aware = metrics(cantedQuad(THETA));
    const blind = metrics(cantedQuad(THETA, { mixer: untiltedMixer() }));
    // aware: starts at the right hover speeds, so there is (almost) no transient at all
    expect(aware.tracking.maxPositionErrorM).toBeLessThan(1e-6);
    expect(aware.tracking.finalPositionErrorM).toBeLessThan(1e-6);
    // blind: collective mg delivers mg cos 25° = 0.906 mg, i.e. an initial sink of (1 - cos θ) g = 0.92 m/s² until the integrator catches up
    // measured: aware 0 m (exact hover), blind 0.184 m peak sink and 0.069 m still low after 4 s
    expect(blind.tracking.maxPositionErrorM).toBeGreaterThan(0.15);
    expect(blind.tracking.maxPositionErrorM).toBeLessThan(0.25);
    expect(blind.tracking.maxPositionErrorM).toBeGreaterThan(20 * aware.tracking.maxPositionErrorM);
    // aware hover thrust per rotor = m g / (4 cos θ)
    const thrust = (1.115 * G) / (4 * Math.cos((THETA * Math.PI) / 180));
    for (const rotor of Object.values(aware.rotors)) expect(Math.abs(rotor.finalThrustN - thrust) / thrust).toBeLessThan(2e-3);
  });

  it('is deterministic and a servo at 0 flies bit for bit the fixed-rotor quad', () => {
    expect(JSON.stringify(flightData(cantedQuad(THETA), 'run_flight', { scenario: 's' }))).toBe(
      JSON.stringify(flightData(cantedQuad(THETA), 'run_flight', { scenario: 's' })),
    );
    const fixed = step(
      step(quadDrone(), 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc,
      'define_flight_scenario',
      { body: 'frame', controller: 'fc', id: 's', durationS: 1 },
    ).doc;
    const shortened = cantedQuad(0, {}, 1);
    expect(metrics(shortened).tracking).toEqual(metrics(fixed).tracking);
  });

  const KAPPA = (0.0466 * 0.254) / (2 * Math.PI * 0.1158);
  const rotorsAt = (): ControllerRuntime['mixerRotors'] =>
    Object.entries(HUBS).map(([id, [x, y]]) => ({
      arm: [x / 1000, y / 1000, 0] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      spin: id === 'r1' || id === 'r2' ? 1 : -1,
      torquePerThrust: KAPPA,
    }));
  /** Unit tangent tilt axes (positive angle cants outward), or the common +y axis. */
  const unitAxes = (common: boolean): [number, number, number][] =>
    Object.values(HUBS).map(([x, y]) => (common ? [0, 1, 0] : [-y / Math.hypot(x, y), x / Math.hypot(x, y), 0]));
  const runtimeOf = (common: boolean): ControllerRuntime =>
    ({
      mixer: untiltedMixer() as unknown as ControllerRuntime['mixer'],
      mixerRotors: rotorsAt(),
      tiltAxes: unitAxes(common),
      explicitMixer: false,
      thrustAxis: [0, 0, 1],
    }) as unknown as ControllerRuntime;

  /** Rodrigues about the unit k of the +z axis, written out by hand: z cos θ + (k × z) sin θ. */
  const tiltedZ = (k: readonly [number, number, number], deg: number): [number, number, number] => {
    const c = Math.cos((deg * Math.PI) / 180);
    const sn = Math.sin((deg * Math.PI) / 180);
    return [k[1] * sn, -k[0] * sn, c];
  };

  it('mixerAt: no angle, zero angles and an explicit mixer return the compiled mixer unchanged', () => {
    const runtime = runtimeOf(false);
    expect(mixerAt(runtime, undefined)).toEqual({ mixer: runtime.mixer, fallback: false });
    expect(mixerAt(runtime, [0, 0, 0, 0]).mixer).toBe(runtime.mixer);
    expect(mixerAt({ ...runtime, explicitMixer: true }, [20, 20, 20, 20]).mixer).toBe(runtime.mixer);
  });

  it('mixerAt with ONE rotor tilted: all 4 columns equal an independently built pseudo-inverse (the sign of θ matters)', () => {
    const runtime = runtimeOf(false);
    for (const deg of [30, -30]) {
      const rotors = rotorsAt().map((rotor, i) => (i === 0 ? { ...rotor, axis: tiltedZ(unitAxes(false)[0] ?? [0, 0, 0], deg) } : rotor));
      const expected = pseudoInverse(effectiveness(rotors, [0, 0, 1])) ?? [];
      const got = mixerAt(runtime, [deg, 0, 0, 0]);
      expect(got.fallback).toBe(false);
      got.mixer.forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(expected[i]?.[j] ?? Number.NaN, 9)));
    }
    const plus = mixerAt(runtime, [30, 0, 0, 0]).mixer;
    const minus = mixerAt(runtime, [-30, 0, 0, 0]).mixer;
    expect(plus.some((row, i) => row.some((value, j) => Math.abs(value - (minus[i]?.[j] ?? value)) > 1e-3))).toBe(true);
  });

  it('mixerAt with every rotor canted 20°: collective 1 / (4 cos θ) per newton', () => {
    expect(mixerAt(runtimeOf(false), [20, 20, 20, 20]).mixer[0]?.[0]).toBeCloseTo(1 / (4 * Math.cos((20 * Math.PI) / 180)), 9);
  });

  it('the thrust-authority floor: 89° still builds the tilted mixer, 89.99° and exactly 90° keep the θ = 0 mixer and say so', () => {
    const runtime = runtimeOf(true);
    const at89 = mixerAt(runtime, [89, 89, 89, 89]);
    expect(at89.fallback).toBe(false);
    expect(at89.mixer[0]?.[0]).toBeCloseTo(1 / (4 * Math.cos((89 * Math.PI) / 180)), 6);
    for (const deg of [89.99, 90]) {
      const out = mixerAt(runtime, [deg, deg, deg, deg]);
      expect(out.fallback).toBe(true);
      expect(out.mixer).toBe(runtime.mixer);
    }
    // one rotor still upright keeps the authority
    expect(mixerAt(runtime, [60, 60, 60, 0]).fallback).toBe(false);
  });
});

describe('closed loop with an asymmetric tilt and the fallback report', () => {
  /** Only the diagonal pair r1, r2 (both ccw) canted 25° outward: the horizontal forces cancel, the vertical share and the yaw reaction of the two spin groups do not. */
  function oneCanted(controller: Record<string, unknown> = {}): CadDocument {
    let doc = quadDrone();
    for (const id of ['r1', 'r2']) {
      const [x, y] = HUBS[id] ?? [0, 0];
      doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: [-y, x, 0], minDeg: -40, maxDeg: 40, initialDeg: 25 }).doc;
    }
    doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc', ...controller }).doc;
    return step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', id: 's', durationS: 4 }).doc;
  }

  it('the tilt-aware mixer holds the point exactly, the θ = 0 mixer drifts', () => {
    const aware = metrics(oneCanted());
    const rotors = Object.entries(HUBS).map(([id, [x, y]]) => ({
      arm: [x / 1000, y / 1000, 0] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      spin: id === 'r1' || id === 'r2' ? 1 : -1,
      torquePerThrust: (0.0466 * 0.254) / (2 * Math.PI * 0.1158),
    }));
    const blind = metrics(oneCanted({ mixer: (pseudoInverse(effectiveness(rotors, [0, 0, 1])) ?? []).map((row) => [...row]) }));
    console.warn(
      'ASYM',
      aware.tracking.maxPositionErrorM,
      aware.tracking.finalPositionErrorM,
      blind.tracking.maxPositionErrorM,
      blind.tracking.finalPositionErrorM,
    );
    // measured: aware 1e-14 m (exact hover), θ = 0 mixer 0.091 m peak and 0.035 m after 4 s
    expect(aware.tracking.maxPositionErrorM).toBeLessThan(1e-9);
    expect(blind.tracking.maxPositionErrorM).toBeGreaterThan(0.05);
  });

  it('rotors at 90° leave no thrust authority: run_flight counts the fallback ticks and warns FLT_MIXER_TILT_FALLBACK', () => {
    let doc = quadDrone();
    for (const id of Object.keys(HUBS))
      doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: [0, 1, 0], minDeg: -90, maxDeg: 90, initialDeg: 90 }).doc;
    doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc;
    doc = step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', id: 's', durationS: 0.5 }).doc;
    const run = metrics(doc);
    expect(run.control?.mixerFallbackTicks).toBeGreaterThan(0);
    expect(run.warnings.join('\n')).toContain('FLT_MIXER_TILT_FALLBACK');
    expect(metrics(cantedQuad(25)).control).not.toHaveProperty('mixerFallbackTicks');
  });
});

describe('failure path', () => {
  it('a controller refused for rank is still a no-op with tilting rotors', () => {
    const doc = step(quadDrone(), 'set_rotor_tilt', { rotor: 'r1', axis: [1, 0, 0], minDeg: -30, maxDeg: 30 }).doc;
    expectNoOp(execute(doc, 'add_flight_controller', { body: 'frame', rotors: ['r1', 'r2'], maxRpm: 7000, id: 'fc' }), doc, 'FLT_MIXER');
  });
});
