/** FLT-D55 tilt servo torque limit: hinge moment closed forms, the DC speed law, run_flight against the closed-form reduced rate, load validation. */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { compileRotor, rotorOutput } from '@dynamics/flight/rotorLaw';
import { flightOf } from '@dynamics/flight/model';
import { flightDocument } from '@dynamics/flight/document';
import { hingeLoadNm, loadedRateDegS } from '@dynamics/flight/servoTorque';
import { tiltProblem, type RotorTilt } from '@dynamics/flight/rotorTilt';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp } from '../../helpers/expectNoOp';
import { airframe, flightData, rotorParams, step } from './flightFixture';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const CT = 0.1;
const RPM = 3000;
const D = 0.254;
const THRUST = CT * 1.225 * (RPM / 60) ** 2 * D ** 4;
const SPIN_INERTIA = 1e-4;
const OMEGA = 2 * Math.PI * (RPM / 60);
const RESTING = { position: [0, 0, 0], orientation: [1, 0, 0, 0], linearVelocity: [0, 0, 0], angularVelocity: [0, 0, 0] } as const;

function rotorDoc(rotor: Record<string, unknown>, tilt: Record<string, unknown>): CadDocument {
  const base = step(airframe(1, [0.01, 0.01, 0.01], [0, 0, 0]), 'add_rotor', {
    ...rotorParams({ id: 'r', rpm: RPM, thrustCoefficient: CT, powerCoefficient: 0, ...rotor }),
  }).doc;
  return step(base, 'set_rotor_tilt', { rotor: 'r', minDeg: -60, maxDeg: 60, ...tilt }).doc;
}

function runtimeOf(doc: CadDocument): ReturnType<typeof compileRotor> {
  const found = flightOf(doc).rotors['r'];
  if (found === undefined) throw new Error('no rotor');
  return compileRotor(found, [0, 0, 0], 1);
}

const SERVO = { stallTorqueNm: 2, noLoadRateDegS: 100 };

describe('hinge moment (closed forms)', () => {
  const load = (doc: CadDocument, angularVelocity: readonly [number, number, number], tiltDeg = 0): number => {
    const runtime = runtimeOf(doc);
    const body = { ...RESTING, angularVelocity };
    return hingeLoadNm(runtime, body, RPM, tiltDeg, rotorOutput(runtime, body, RPM, tiltDeg));
  };

  it('a rotor spinning at Ω with the body yawing at r loads a pitch-tilt hinge with I Ω r (axis x, hinge y, yaw z)', () => {
    const doc = rotorDoc({ axis: [1, 0, 0], spinInertiaKgM2: SPIN_INERTIA }, { axis: [0, 1, 0], ...SERVO });
    const r = 0.8;
    // k · (ω × H) = k · (r z × I Ω x) = I Ω r; the moment on the body about +k is its negative for a ccw rotor
    expect(load(doc, [0, 0, r])).toBeCloseTo(-SPIN_INERTIA * OMEGA * r, 12);
    expect(load(doc, [0, 0, 0])).toBe(0);
    expect(load(doc, [r, 0, 0])).toBeCloseTo(0, 15);
    const cw = rotorDoc({ axis: [1, 0, 0], spinInertiaKgM2: SPIN_INERTIA, spin: 'cw' }, { axis: [0, 1, 0], ...SERVO });
    expect(load(cw, [0, 0, r])).toBeCloseTo(SPIN_INERTIA * OMEGA * r, 12);
  });

  it('the servo own turning θ̇ k does not load its hinge: the term is perpendicular to k', () => {
    const doc = rotorDoc({ axis: [1, 0, 0], spinInertiaKgM2: SPIN_INERTIA }, { axis: [0, 1, 0], ...SERVO });
    const runtime = runtimeOf(doc);
    const withRate = rotorOutput(runtime, RESTING, RPM, 0, 90).moment;
    const noRate = rotorOutput(runtime, RESTING, RPM, 0, 0).moment;
    expect(withRate[1]).toBeCloseTo(noRate[1], 15);
  });

  it('the thrust arm gives c T about +k; zero without one', () => {
    const doc = rotorDoc({}, { axis: [0, 1, 0], ...SERVO, thrustArmM: 0.05 });
    expect(load(doc, [0, 0, 0])).toBeCloseTo(0.05 * THRUST, 12);
    expect(load(rotorDoc({}, { axis: [0, 1, 0], ...SERVO }), [0, 0, 0])).toBe(0);
  });

  it('the shaft reaction loads the hinge by -s Q (k · a) when the axis is not perpendicular to the thrust', () => {
    const doc = rotorDoc({ powerCoefficient: 0.05 }, { axis: [1, 0, 1], ...SERVO });
    const runtime = runtimeOf(doc);
    const q = rotorOutput(runtime, RESTING, RPM, 0).torque;
    expect(q).toBeGreaterThan(0);
    expect(load(doc, [0, 0, 0])).toBeCloseTo(-q / Math.SQRT2, 12);
  });
});

describe('servo speed law (closed forms)', () => {
  const rate = (loadNm: number, command: number): ReturnType<typeof loadedRateDegS> => loadedRateDegS(2, 100, loadNm, command);

  it('no load or margin: the commanded speed', () => {
    expect(rate(0, 50)).toEqual({ rateDegS: 50, saturated: false });
    expect(rate(0, 150)).toEqual({ rateDegS: 100, saturated: false });
    // available at 50 deg/s: 2 (1 - 0.5) = 1 N·m; demand 1 N·m is on the edge
    expect(rate(-1, 50)).toEqual({ rateDegS: 50, saturated: false });
    expect(rate(0.5, 50)).toEqual({ rateDegS: 50, saturated: false });
  });

  it('load past the available torque: ω = ω_noload (1 - |D| / τ_stall), in the commanded direction', () => {
    expect(rate(-1.5, 50)).toEqual({ rateDegS: 25, saturated: true });
    expect(rate(1.5, -50)).toEqual({ rateDegS: -25, saturated: true });
    expect(rate(-2, 50)).toEqual({ rateDegS: 0, saturated: true });
  });

  it('past stall the load back-drives: ω = ω_noload (|D| / τ_stall - 1) in the load direction', () => {
    expect(rate(-3, 50).rateDegS).toBeCloseTo(-50, 12);
    expect(rate(-3, 0)).toEqual({ rateDegS: -50, saturated: true });
    expect(rate(3, 0)).toEqual({ rateDegS: 50, saturated: true });
    expect(rate(3, 20).rateDegS).toBeCloseTo(50, 12);
    expect(rate(2.2, 50).rateDegS).toBeCloseTo(50, 12);
  });

  it('holding within the stall torque stays put; an assisting load below stall changes nothing', () => {
    expect(rate(1.9, 0)).toEqual({ rateDegS: 0, saturated: false });
    expect(rate(1.9, 50)).toEqual({ rateDegS: 50, saturated: false });
  });
});

describe('torque-model fields', () => {
  const base: RotorTilt = { axis: [0, 1, 0], minDeg: -60, maxDeg: 60, initialDeg: 0 };

  it('are validated together', () => {
    expect(tiltProblem({ ...base, stallTorqueNm: 1, rateDegS: 10 })).toBeNull();
    expect(tiltProblem({ ...base, stallTorqueNm: 1, noLoadRateDegS: 50, rateDegS: 50, thrustArmM: -0.1 })).toBeNull();
    expect(tiltProblem({ ...base, stallTorqueNm: 1 })).toContain('no-load speed');
    expect(tiltProblem({ ...base, stallTorqueNm: 0, rateDegS: 10 })).toContain('stall torque');
    expect(tiltProblem({ ...base, stallTorqueNm: 1, noLoadRateDegS: 0 })).toContain('no-load rate');
    expect(tiltProblem({ ...base, stallTorqueNm: 1, noLoadRateDegS: 10, rateDegS: 20 })).toContain('above the no-load');
    expect(tiltProblem({ ...base, stallTorqueNm: 1, rateDegS: 10, thrustArmM: Number.NaN })).toContain('thrust arm');
    expect(tiltProblem({ ...base, noLoadRateDegS: 10 })).toContain('needs stallTorqueNm');
    expect(tiltProblem({ ...base, thrustArmM: 0.1 })).toContain('needs stallTorqueNm');
  });

  it.each([
    ['a zero stall torque', { stallTorqueNm: 0, rateDegS: 10 }, 'invalid params'],
    ['a stall torque without a no-load speed', { stallTorqueNm: 1 }, 'no-load speed'],
    ['a no-load rate of 0', { stallTorqueNm: 1, noLoadRateDegS: 0 }, 'invalid params'],
    ['a rate cap above the no-load rate', { stallTorqueNm: 1, noLoadRateDegS: 10, rateDegS: 20 }, 'above the no-load'],
    ['a no-load rate without a stall torque', { noLoadRateDegS: 10 }, 'needs stallTorqueNm'],
    ['a thrust arm without a stall torque', { thrustArmM: 0.1 }, 'needs stallTorqueNm'],
  ])('set_rotor_tilt is a no-op for %s', (_, override, text) => {
    const doc = rotorDoc({}, { axis: [0, 1, 0] });
    expectNoOp(execute(doc, 'set_rotor_tilt', { rotor: 'r', axis: [0, 1, 0], minDeg: -60, maxDeg: 60, ...override }), doc, text);
  });

  it('are stored, reported and validated on load', () => {
    const doc = rotorDoc({}, { axis: [0, 1, 0], ...SERVO, thrustArmM: -0.5, rateDegS: 80 });
    expect(flightOf(doc).rotors['r']?.tilt).toMatchObject({ stallTorqueNm: 2, noLoadRateDegS: 100, thrustArmM: -0.5, rateDegS: 80 });
    expect(execute(doc, 'set_rotor_tilt', { rotor: 'r', axis: [0, 1, 0], minDeg: -60, maxDeg: 60, ...SERVO }).summary).toContain(
      'torque limit',
    );
    const raw = JSON.parse(JSON.stringify(doc)) as { flight: { rotors: Record<string, { tilt: Record<string, unknown> }> } };
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>)).toEqual([]);
    Object.assign(raw.flight.rotors['r']?.tilt ?? {}, { noLoadRateDegS: 10 });
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>).join()).toContain('above the no-load');
    Object.assign(raw.flight.rotors['r']?.tilt ?? {}, { stallTorqueNm: -1 });
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>).length).toBeGreaterThan(0);
  });
});

type RunData = {
  rotors: Record<string, { finalTiltDeg: number; peakHingeMomentNm?: number; servoStallTime?: number; servoMechanicalEnergyJ?: number }>;
  warnings?: string[];
  series: { times: number[]; rotors: Record<string, { tiltDeg: number[] }> };
};

describe('run_flight with a loaded servo (MuJoCo)', () => {
  // thrust arm -0.5 m: the hinge loads the assembly with -0.5 T about +y, so a +y rotation is opposed by D = +0.5 T
  const LOAD = 0.5 * THRUST;
  const scenario = (doc: CadDocument, setpoints: Record<string, unknown>[], durationS = 2): CadDocument =>
    step(doc, 'define_flight_scenario', { body: 'frame', id: 's', durationS, setpoints }).doc;
  const run = (doc: CadDocument): RunData =>
    flightData(doc, 'run_flight', { scenario: 's', detail: 'series', timestep: 0.001, sampleRate: 100 }) as unknown as RunData;
  const angleAt = (data: RunData, time: number): number =>
    data.series.rotors['r']?.tiltDeg[data.series.times.findIndex((t) => Math.abs(t - time) < 1e-6)] ?? Number.NaN;
  const lastAngle = (data: RunData): number => data.series.rotors['r']?.tiltDeg.at(-1) ?? Number.NaN;
  const command = [{ t: 0 }, { t: 0.2, tiltDeg: { r: 40 } }];

  it('with margin the servo runs at the rate cap: reaches 40° at 0.2 + 40 / 80 s, no saturation', () => {
    const data = run(
      scenario(rotorDoc({}, { axis: [0, 1, 0], stallTorqueNm: 4, noLoadRateDegS: 200, rateDegS: 80, thrustArmM: -0.5 }), command),
    );
    expect(angleAt(data, 0.45)).toBeCloseTo(20, 0);
    expect(angleAt(data, 0.7)).toBeCloseTo(40, 0);
    expect(lastAngle(data)).toBeCloseTo(40, 9);
    expect(data.rotors['r']?.servoStallTime).toBe(0);
    expect(data.rotors['r']?.peakHingeMomentNm).toBeCloseTo(LOAD, 6);
    expect(data.warnings?.join('\n') ?? '').not.toContain('FLT_TILT_SERVO_SATURATED');
  });

  it('past the available torque it slows to ω_noload (1 - D / τ_stall) and reaches 40° at the closed-form time', () => {
    const noLoad = 100;
    const stall = 1;
    const speed = noLoad * (1 - LOAD / stall);
    expect(LOAD).toBeLessThan(stall);
    const doc = rotorDoc({}, { axis: [0, 1, 0], stallTorqueNm: stall, noLoadRateDegS: noLoad, rateDegS: 90, thrustArmM: -0.5 });
    const data = run(scenario(doc, command));
    expect(angleAt(data, 0.7)).toBeCloseTo(speed * 0.5, 0);
    const arrival = 0.2 + 40 / speed;
    expect(arrival).toBeLessThan(2);
    expect(angleAt(data, Math.floor((arrival - 0.1) * 100) / 100)).toBeLessThan(40);
    expect(lastAngle(data)).toBeCloseTo(40, 9);
    expect(data.rotors['r']?.peakHingeMomentNm).toBeCloseTo(LOAD, 6);
    expect(data.rotors['r']?.servoStallTime).toBeCloseTo(40 / speed, 2);
    // the servo pushed D = LOAD through 40° against the load
    expect(data.rotors['r']?.servoMechanicalEnergyJ).toBeCloseTo(LOAD * ((40 * Math.PI) / 180), 3);
    expect(data.warnings?.join('\n')).toContain('FLT_TILT_SERVO_SATURATED');
  });

  it('a servo that holds within its stall torque stays put; commanded against a load above stall it is back-driven', () => {
    const holds = run(scenario(rotorDoc({}, { axis: [0, 1, 0], stallTorqueNm: 1, noLoadRateDegS: 100, thrustArmM: -0.5 }), [{ t: 0 }], 1));
    expect(holds.rotors['r']?.finalTiltDeg).toBe(0);
    expect(holds.rotors['r']?.servoStallTime).toBe(0);
    const weak = { axis: [0, 1, 0], stallTorqueNm: 0.5, noLoadRateDegS: 100, thrustArmM: -0.5 };
    // load 0.637 N·m > 0.5: the load (about -y) turns the servo toward -y at ω_noload (D / τ_stall - 1)
    const back = run(scenario(rotorDoc({}, weak), command, 1));
    const backSpeed = 100 * (LOAD / 0.5 - 1);
    expect(lastAngle(back)).toBeCloseTo(-backSpeed, 1);
    expect(back.rotors['r']?.servoStallTime).toBeCloseTo(1, 6);
    expect(back.rotors['r']?.servoMechanicalEnergyJ).toBe(0);
  });

  it('the servo clamps at its travel limit when back-driven', () => {
    const doc = rotorDoc({}, { axis: [0, 1, 0], stallTorqueNm: 0.1, noLoadRateDegS: 100, thrustArmM: -0.5, minDeg: -10 });
    const data = run(scenario(doc, [{ t: 0 }], 1));
    expect(data.rotors['r']?.finalTiltDeg).toBe(-10);
    // back-driven at 100 (0.637 / 0.1 - 1) = 537 deg/s for 10 deg, then held by the stop (not counted as stall time)
    expect(data.rotors['r']?.servoStallTime).toBeCloseTo(10 / (100 * (LOAD / 0.1 - 1)), 2);
  });
});

describe('fields absent: the earlier output, bit for bit', () => {
  it('a rate / lag tilt run keeps its exact run_flight JSON (sha-256 of the series)', () => {
    const tilt = { axis: [0, 1, 0], rateDegS: 100, timeConstantS: 0.05, holdPowerW: 0.4, energyPerDegJ: 0.01 };
    const doc = step(rotorDoc({ spinInertiaKgM2: SPIN_INERTIA, powerCoefficient: 0.05 }, tilt), 'define_flight_scenario', {
      body: 'frame',
      id: 's',
      durationS: 1,
      setpoints: [{ t: 0 }, { t: 0.2, tiltDeg: { r: 40 } }],
    }).doc;
    const data = flightData(doc, 'run_flight', { scenario: 's', detail: 'series', timestep: 0.001, sampleRate: 100 });
    const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    expect(hash).toBe('e01a8e7bfe4a9e4d1f2ea997b3fb1e423a1822f70a3b5f9ec1304b89c4980adc');
  });
});
