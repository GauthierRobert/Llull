/** 13 FLT-M6 tilt servos: the servo law, the rotated rotor wrench, set_rotor_tilt / scenario tiltDeg validation, and run_flight on MuJoCo. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { compileRotor, rotorOutput } from '@dynamics/flight/rotorLaw';
import { flightOf } from '@dynamics/flight/model';
import { flightDocument } from '@dynamics/flight/document';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { airframe, flightData, rotorParams, step } from './flightFixture';
import {
  tiltAxisProblem,
  clampTiltDeg,
  pwmOfTiltControl,
  stepTiltDeg,
  tiltDegOfPwm,
  tiltProblem,
  type RotorTilt,
} from '@dynamics/flight/rotorTilt';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const CT = 0.1;
const RPM = 3000;
const D = 0.254;
/** T = Ct ρ n² D⁴ at n = RPM / 60 rev/s. */
const THRUST = CT * 1.225 * (RPM / 60) ** 2 * D ** 4;

const TILT = { rotor: 'r', axis: [0, 1, 0], minDeg: -60, maxDeg: 60 };

/** A 1 kg body in zero gravity with one torque-free rotor (Cp = 0, no spin inertia) whose thrust passes through the centre of mass. */
function tiltRotor(tilt: Record<string, unknown> | null): CadDocument {
  const doc = step(airframe(1, [0.01, 0.01, 0.01], [0, 0, 0]), 'add_rotor', {
    ...rotorParams({ id: 'r', rpm: RPM, thrustCoefficient: CT, powerCoefficient: 0 }),
  }).doc;
  return tilt === null ? doc : step(doc, 'set_rotor_tilt', { ...TILT, ...tilt }).doc;
}

const kinematics = { position: [0, 0, 0], orientation: [1, 0, 0, 0], linearVelocity: [0, 0, 0], angularVelocity: [0, 0, 0] } as const;

describe('servo law', () => {
  const tilt: RotorTilt = { axis: [0, 1, 0], minDeg: -60, maxDeg: 60, initialDeg: 0 };

  it('a first-order lag reaches 1 - 1/e = 63.2 % of a step after one time constant', () => {
    const lag = { ...tilt, timeConstantS: 0.1 };
    let angle = 0;
    for (let i = 0; i < 100; i++) angle = stepTiltDeg(lag, angle, 40, 0.001);
    expect(angle / 40).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(angle / 40).toBeCloseTo(0.632, 3);
  });

  it('a rate-limited step takes Δθ / rate and then holds the (clamped) target', () => {
    const slew = { ...tilt, rateDegS: 50 };
    let angle = 0;
    for (let i = 0; i < 400; i++) angle = stepTiltDeg(slew, angle, 20, 0.001);
    expect(angle).toBeCloseTo(20, 9);
    angle = 0;
    for (let i = 0; i < 399; i++) angle = stepTiltDeg(slew, angle, 20, 0.001);
    expect(angle).toBeCloseTo(19.95, 9);
    expect(stepTiltDeg(slew, 59.99, 500, 1)).toBe(60);
    expect(stepTiltDeg(slew, 0, -500, 0.5)).toBe(-25);
  });

  it('lag and rate cap compose; no servo law is instantaneous', () => {
    expect(stepTiltDeg({ ...tilt, timeConstantS: 0.1, rateDegS: 10 }, 0, 40, 0.01)).toBeCloseTo(0.1, 12);
    expect(stepTiltDeg(tilt, 0, 40, 0.001)).toBe(40);
    expect(clampTiltDeg(tilt, 90)).toBe(60);
  });

  it('decodes PWM 1000..2000 and PX4 controls onto the limits; no signal holds', () => {
    expect(tiltDegOfPwm(tilt, 1000)).toBe(-60);
    expect(tiltDegOfPwm(tilt, 1500)).toBe(0);
    expect(tiltDegOfPwm(tilt, 2500)).toBe(60);
    expect(tiltDegOfPwm(tilt, 0)).toBeNull();
    expect(tiltDegOfPwm(tilt, Number.NaN)).toBeNull();
    expect(pwmOfTiltControl(tilt, -1)).toBe(1000);
    expect(pwmOfTiltControl(tilt, 0)).toBe(1500);
    expect(pwmOfTiltControl({ ...tilt, controlRange: 'unipolar' }, 0.25)).toBe(1250);
    expect(pwmOfTiltControl(tilt, Number.NaN)).toBe(0);
  });

  it('refuses invalid servos', () => {
    expect(tiltAxisProblem([0, 0, 1], [0, 0, 0])).toContain('non-zero');
    expect(tiltAxisProblem([0, 0, 1], [0, 0, -3])).toContain('parallel');
    expect(tiltAxisProblem([0, 0, 1], [1e200, 0, 0])).toBeNull();
    expect(tiltAxisProblem([0, 0, 1], [0, 0, 1e200])).toContain('parallel');
    expect(tiltAxisProblem([0, 0, 1], [Infinity, 0, 0])).toContain('finite');
    expect(tiltProblem({ ...tilt, minDeg: 10, maxDeg: -10 })).toContain('inverted');
    expect(tiltProblem({ ...tilt, minDeg: -200 })).toContain('180');
    expect(tiltProblem({ ...tilt, initialDeg: 90 })).toContain('initial');
    expect(tiltProblem({ ...tilt, rateDegS: 0 })).toContain('rate');
    expect(tiltProblem({ ...tilt, timeConstantS: -1 })).toContain('time constant');
    expect(tiltProblem({ ...tilt, channel: 17 })).toContain('channel');
    expect(tiltProblem({ ...tilt, channel: 5 })).toBeNull();
  });
});

describe('tilted rotor wrench', () => {
  const rotor = (doc: CadDocument): ReturnType<typeof compileRotor> => {
    const found = flightOf(doc).rotors['r'];
    if (found === undefined) throw new Error('no rotor');
    return compileRotor(found, [0, 0, 0], 1);
  };

  it('a rotor tilted by θ gives horizontal thrust T sin θ and vertical T cos θ; θ = 0 is the fixed rotor bit for bit', () => {
    const runtime = rotor(tiltRotor({ initialDeg: 30 }));
    const out = rotorOutput(runtime, kinematics, undefined, 30);
    expect(out.thrust).toBeCloseTo(THRUST, 12);
    expect(out.force[0]).toBeCloseTo(THRUST * Math.sin(Math.PI / 6), 12);
    expect(out.force[1]).toBeCloseTo(0, 12);
    expect(out.force[2]).toBeCloseTo(THRUST * Math.cos(Math.PI / 6), 12);
    const fixed = rotorOutput(rotor(tiltRotor(null)), kinematics);
    expect(rotorOutput(runtime, kinematics, undefined, 0)).toEqual(fixed);
  });

  it('the reaction torque turns with the axis', () => {
    const doc = step(
      step(
        airframe(1, [0.01, 0.01, 0.01], [0, 0, 0]),
        'add_rotor',
        rotorParams({ id: 'r', rpm: RPM, thrustCoefficient: CT, powerCoefficient: 0.05 }),
      ).doc,
      'set_rotor_tilt',
      { ...TILT },
    ).doc;
    const out = rotorOutput(rotor(doc), kinematics, undefined, 90);
    // 90° about +y turns +z into +x: the ccw reaction -Q about the axis is -Q along +x
    expect(out.moment[0]).toBeCloseTo(-out.torque, 12);
    expect(out.moment[2]).toBeCloseTo(0, 9);
  });
});

describe('gyroscopic torque of the tilting rotor', () => {
  const spinning = (): ReturnType<typeof compileRotor> => {
    const doc = step(
      step(
        airframe(1, [0.01, 0.01, 0.01], [0, 0, 0]),
        'add_rotor',
        rotorParams({ id: 'r', rpm: RPM, thrustCoefficient: CT, powerCoefficient: 0, spinInertiaKgM2: 1e-4 }),
      ).doc,
      'set_rotor_tilt',
      { ...TILT },
    ).doc;
    const found = flightOf(doc).rotors['r'];
    if (found === undefined) throw new Error('no rotor');
    return compileRotor(found, [0, 0, 0], 1);
  };
  const H = 1e-4 * 2 * Math.PI * (RPM / 60);

  it('a constant tilt rate at ω = 0 gives -I_s Ω s θ̇ along k × a(θ)', () => {
    const rate = 90;
    const out = rotorOutput(spinning(), kinematics, undefined, 0, rate);
    const thetaDot = (rate * Math.PI) / 180;
    // k = +y, a = +z: k × a = +x; ccw spin s = +1
    expect(out.moment[0]).toBeCloseTo(-H * thetaDot, 12);
    expect(out.moment[1]).toBeCloseTo(0, 12);
    expect(out.moment[2]).toBeCloseTo(0, 12);
    expect(rotorOutput(spinning(), kinematics, undefined, 0, 0).moment).toEqual([0, 0, 0]);
  });

  it('at 90° with ω ≠ 0 the body-rate term is -ω × H on the turned axis (x)', () => {
    const omega = [0.3, -0.7, 0.5] as const;
    const out = rotorOutput(spinning(), { ...kinematics, angularVelocity: omega }, undefined, 90);
    const h = [H, 0, 0];
    expect(out.moment[0]).toBeCloseTo(-(omega[1] * h[2]! - omega[2] * h[1]!), 12);
    expect(out.moment[1]).toBeCloseTo(-(omega[2] * h[0]! - omega[0] * h[2]!), 12);
    expect(out.moment[2]).toBeCloseTo(-(omega[0] * h[1]! - omega[1] * h[0]!), 12);
  });
});

describe('set_rotor_tilt', () => {
  it('stores the servo on the rotor and reports it', () => {
    const doc = tiltRotor(null);
    const result = execute(doc, 'set_rotor_tilt', { ...TILT, initialDeg: 10, rateDegS: 90, timeConstantS: 0.05, channel: 6 });
    expect(result.affected).toEqual(['r']);
    expect(flightOf(result.document).rotors['r']?.tilt).toEqual({
      axis: [0, 1, 0],
      minDeg: -60,
      maxDeg: 60,
      initialDeg: 10,
      rateDegS: 90,
      timeConstantS: 0.05,
      channel: 6,
    });
    expect(result.summary).toContain('SITL channel 6');
    expectPure(doc, () => execute(doc, 'set_rotor_tilt', { ...TILT }));
    expect(flightDocument.validate(JSON.parse(JSON.stringify(result.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('defaults the initial angle to 0 clamped into the limits', () => {
    expect(
      flightOf(execute(tiltRotor(null), 'set_rotor_tilt', { ...TILT, minDeg: 10, maxDeg: 50 }).document).rotors['r']?.tilt?.initialDeg,
    ).toBe(10);
  });

  it.each([
    ['an unknown rotor', { rotor: 'nope' }, "no rotor 'nope'"],
    ['inverted limits', { minDeg: 30, maxDeg: -30 }, 'inverted'],
    ['a zero axis', { axis: [0, 0, 0] }, 'non-zero'],
    ['an axis parallel to the thrust axis', { axis: [0, 0, 2] }, 'parallel'],
    ['an initial angle outside the limits', { initialDeg: 70 }, 'initial'],
    ['a rate of 0', { rateDegS: 0 }, 'invalid params'],
    ['a negative time constant', { timeConstantS: -1 }, 'invalid params'],
    ['a channel above 16', { channel: 17 }, 'invalid params'],
    ['a channel of 0', { channel: 0 }, 'invalid params'],
  ])('is a no-op for %s', (_, override, text) => {
    const doc = tiltRotor(null);
    expectNoOp(execute(doc, 'set_rotor_tilt', { ...TILT, ...override }), doc, text);
  });

  it('scenario tiltDeg set-points need a rotor with a servo on the body, inside its limits', () => {
    const plain = tiltRotor(null);
    const bad = (doc: CadDocument, tiltDeg: Record<string, number>): ReturnType<typeof execute> =>
      execute(doc, 'define_flight_scenario', { body: 'frame', durationS: 1, setpoints: [{ t: 0, tiltDeg }] });
    expectNoOp(bad(plain, { r: 10 }), plain, 'not a rotor with a tilt servo');
    const tilting = tiltRotor({});
    expectNoOp(bad(tilting, { r: 70 }), tilting, 'outside its servo limits');
    expectNoOp(bad(tilting, { ghost: 1 }), tilting, 'not a rotor with a tilt servo');
    expect(bad(tilting, { r: 20 }).affected).toHaveLength(1);
  });

  it('deleting the rotor drops the scenario tilt commands; reload validation names a bad command', () => {
    const doc = step(tiltRotor({}), 'define_flight_scenario', {
      body: 'frame',
      durationS: 1,
      id: 's',
      setpoints: [{ t: 0, tiltDeg: { r: 20 } }],
    }).doc;
    const raw = JSON.parse(JSON.stringify(doc)) as Record<
      string,
      { scenarios: Record<string, { setpoints: { tiltDeg?: Record<string, number> }[] }> }
    >;
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>)).toEqual([]);
    const setpoint = raw['flight']?.scenarios['s']?.setpoints[0];
    if (setpoint?.tiltDeg !== undefined) setpoint.tiltDeg['r'] = 99;
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>).join()).toContain('outside the servo limits');
    const gone = execute(doc, 'delete_dynamics_item', { id: 'r' });
    expect(flightOf(gone.document).scenarios?.['s']?.setpoints[0]?.tiltDeg).toBeUndefined();
  });
});

describe('narrowing a tilt under a scenario command', () => {
  it('is refused with the scenario id; the sequence the command allows loads', () => {
    const doc = step(tiltRotor({}), 'define_flight_scenario', {
      body: 'frame',
      durationS: 1,
      id: 'sc',
      setpoints: [{ t: 0, tiltDeg: { r: 50 } }],
    }).doc;
    expectNoOp(execute(doc, 'set_rotor_tilt', { ...TILT, maxDeg: 30 }), doc, "scenario 'sc'");
    const widened = execute(doc, 'set_rotor_tilt', { ...TILT, maxDeg: 80 }).document;
    expect(flightDocument.validate(JSON.parse(JSON.stringify(widened)) as Record<string, unknown>)).toEqual([]);
  });
});

describe('load validation of tilt data', () => {
  type Raw = {
    flight: {
      rotors: Record<string, { tilt?: Record<string, unknown> }>;
      scenarios: Record<string, { setpoints: Record<string, unknown>[] }>;
    };
  };
  const raw = (): Raw => {
    const doc = step(tiltRotor({}), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1 }).doc;
    return JSON.parse(JSON.stringify(doc)) as Raw;
  };
  const errors = (value: Raw): string => flightDocument.validate(value as unknown as Record<string, unknown>).join('\n');

  it('names an invalid servo, a reserved tilt key and a command for a rotor without a servo', () => {
    const inverted = raw();
    Object.assign(inverted.flight.rotors['r']?.tilt ?? {}, { minDeg: 50, maxDeg: -50 });
    expect(errors(inverted)).toContain('flight.rotors.r.tilt: tilt limits are inverted');
    const reserved = JSON.parse(JSON.stringify(raw()).replace('"yawDeg":0}', '"yawDeg":0,"tiltDeg":{"__proto__":1}}')) as Raw;
    expect(errors(reserved)).toContain('tiltDeg.__proto__: reserved key');
    const parallel = raw();
    Object.assign(parallel.flight.rotors['r']?.tilt ?? {}, { axis: [0, 0, 3] });
    expect(errors(parallel)).toContain('parallel');
    const huge = raw();
    Object.assign(huge.flight.rotors['r']?.tilt ?? {}, { axis: [0, 0, 1e200] });
    expect(errors(huge)).toContain('parallel');
    const hugeOk = raw();
    Object.assign(hugeOk.flight.rotors['r']?.tilt ?? {}, { axis: [1e200, 0, 0] });
    expect(errors(hugeOk)).toBe('');
    const ghost = raw();
    Object.assign(ghost.flight.scenarios['s']?.setpoints[0] ?? {}, { tiltDeg: { nothing: 1 } });
    expect(errors(ghost)).toContain("'nothing' is not a rotor with a tilt servo");
  });
});

describe('run_flight with a tilting rotor (MuJoCo)', () => {
  const series = (
    doc: CadDocument,
    params: Record<string, unknown> = {},
  ): { times: number[]; positionM: number[][]; rotors: Record<string, { tiltDeg: number[] }> } =>
    (
      flightData(doc, 'run_flight', { scenario: 's', detail: 'series', timestep: 0.001, sampleRate: 100, ...params }) as unknown as {
        series: ReturnType<typeof series>;
      }
    ).series;

  it('a held tilt of 30° accelerates the 1 kg body by T sin30° across and T cos30° along: x = ½ a t²', () => {
    const doc = step(tiltRotor({ initialDeg: 30 }), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1 }).doc;
    const { positionM, times } = series(doc);
    const last = positionM.length - 1;
    expect(times[last]).toBeCloseTo(1, 6);
    expect(positionM[last]?.[0]).toBeCloseTo(0.5 * THRUST * Math.sin(Math.PI / 6), 3);
    expect(positionM[last]?.[2]).toBeCloseTo(0.5 * THRUST * Math.cos(Math.PI / 6), 3);
    const data = flightData(doc, 'run_flight', { scenario: 's' }) as { rotors: Record<string, { finalTiltDeg?: number }> };
    expect(data.rotors['r']?.finalTiltDeg).toBeCloseTo(30, 9);
  });

  const stepScenario = (tilt: Record<string, unknown>): CadDocument =>
    step(tiltRotor(tilt), 'define_flight_scenario', {
      body: 'frame',
      id: 's',
      durationS: 1,
      setpoints: [{ t: 0 }, { t: 0.2, tiltDeg: { r: 40 } }],
    }).doc;

  it('a rate-limited command (100 deg/s) reaches 40° at 0.2 + 40/100 = 0.6 s', () => {
    const data = series(stepScenario({ rateDegS: 100 }));
    const at = (time: number): number => data.rotors['r']?.tiltDeg[data.times.findIndex((t) => Math.abs(t - time) < 1e-6)] ?? Number.NaN;
    expect(at(0.1)).toBe(0);
    expect(at(0.4)).toBeCloseTo(20, 0);
    expect(at(0.6)).toBeCloseTo(40, 0);
    expect(at(0.9)).toBe(40);
  });

  it('a first-order lag (τ = 0.1 s) is at 63.2 % of the command one time constant after it', () => {
    const data = series(stepScenario({ timeConstantS: 0.1 }));
    const at = (time: number): number => data.rotors['r']?.tiltDeg[data.times.findIndex((t) => Math.abs(t - time) < 1e-6)] ?? Number.NaN;
    expect(at(0.3)).toBeCloseTo(40 * (1 - Math.exp(-1)), 0);
    expect(at(0.9)).toBeCloseTo(40, 1);
  });

  it('is deterministic and a fixed rotor reports no tilt', () => {
    const doc = stepScenario({ rateDegS: 100, timeConstantS: 0.05 });
    expect(JSON.stringify(flightData(doc, 'run_flight', { scenario: 's', detail: 'series' }))).toBe(
      JSON.stringify(flightData(doc, 'run_flight', { scenario: 's', detail: 'series' })),
    );
    const fixed = step(tiltRotor(null), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 0.2 }).doc;
    const data = flightData(fixed, 'run_flight', { scenario: 's', detail: 'series' }) as {
      rotors: Record<string, object>;
      series: { rotors: Record<string, object> };
    };
    expect(data.rotors['r']).not.toHaveProperty('finalTiltDeg');
    expect(data.series.rotors['r']).not.toHaveProperty('tiltDeg');
  });

  it('a rotor with a servo held at 0 flies the very same trajectory as the fixed rotor', () => {
    const run = (tilt: Record<string, unknown> | null): unknown =>
      series(step(tiltRotor(tilt), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 0.5 }).doc).positionM;
    expect(run({ timeConstantS: 0.1 })).toEqual(run(null));
  });
});
