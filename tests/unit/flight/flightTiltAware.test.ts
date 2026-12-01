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
    expect(aware.tracking.maxPositionErrorM).toBeLessThan(0.01);
    expect(aware.tracking.finalPositionErrorM).toBeLessThan(0.01);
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

  it('mixerAt: the θ = 0 mixer for no / zero angles, an explicit mixer as given, the θ = 0 mixer when the tilt leaves no vertical authority', () => {
    const base = untiltedMixer() as unknown as ControllerRuntime['mixer'];
    const rotors = Object.entries(HUBS).map(([id, [x, y]]) => ({
      arm: [x / 1000, y / 1000, 0] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      spin: id === 'r1' || id === 'r2' ? 1 : -1,
      torquePerThrust: (0.0466 * 0.254) / (2 * Math.PI * 0.1158),
    }));
    const runtime = {
      mixer: base,
      mixerRotors: rotors,
      tiltAxes: Object.values(HUBS)
        .map(([x, y]) => [-y, x, 0] as [number, number, number])
        .map((v) => [v[0] / 0.25456, v[1] / 0.25456, 0] as [number, number, number]),
      explicitMixer: false,
      thrustAxis: [0, 0, 1],
    } as unknown as ControllerRuntime;
    expect(mixerAt(runtime, undefined)).toBe(base);
    expect(mixerAt(runtime, [0, 0, 0, 0])).toBe(base);
    expect(mixerAt({ ...runtime, explicitMixer: true }, [20, 20, 20, 20])).toBe(base);
    const tilted = mixerAt(runtime, [20, 20, 20, 20]);
    // collective: each rotor carries 1 / (4 cos θ) N per newton of vertical thrust
    expect(tilted[0]?.[0]).toBeCloseTo(1 / (4 * Math.cos((20 * Math.PI) / 180)), 9);
    expect(mixerAt(runtime, [40, 40, 40, 40])).not.toBe(base);
    // every rotor turned past the horizontal: the vertical row vanishes, the compiled mixer is kept
    expect(mixerAt({ ...runtime, mixer: base }, [90, 90, 90, 90]) === base).toBe(true);
  });
});

describe('failure path', () => {
  it('a controller refused for rank is still a no-op with tilting rotors', () => {
    const doc = step(quadDrone(), 'set_rotor_tilt', { rotor: 'r1', axis: [1, 0, 0], minDeg: -30, maxDeg: 30 }).doc;
    expectNoOp(execute(doc, 'add_flight_controller', { body: 'frame', rotors: ['r1', 'r2'], maxRpm: 7000, id: 'fc' }), doc, 'FLT_MIXER');
  });
});
