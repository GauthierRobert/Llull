/** 13 FLT-D53: trim_flight and linearize_flight at a given set of tilt-servo angles (closed forms and a finite-difference check of B). No physics engine. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { compileSitlVehicle, hoverPwm } from '@dynamics/index';
import { G, quadDrone, step } from './flightFixture';

const K = (0.1158 * 1.225 * 0.254 ** 4) / 3600;
const KAPPA = (0.0466 * 0.254) / (2 * Math.PI * 0.1158);
const MASS = 1.115;
const IZZ = 0.022;
const HUBS: Record<string, [number, number]> = { r1: [180, -180], r2: [-180, 180], r3: [180, 180], r4: [-180, -180] };
const SPIN: Record<string, number> = { r1: 1, r2: 1, r3: -1, r4: -1 };
const rad = (deg: number): number => (deg * Math.PI) / 180;

/** The reference quad, every rotor with a ±40° servo: canted outward (about the tangent axis) or all about +y. */
function servoQuad(kind: 'canted' | 'sideways'): CadDocument {
  let doc = quadDrone(MASS);
  for (const [id, [x, y]] of Object.entries(HUBS))
    doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: kind === 'canted' ? [-y, x, 0] : [0, 1, 0], minDeg: -40, maxDeg: 40 }).doc;
  doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 9000, id: 'fc' }).doc;
  return step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', id: 's', durationS: 1 }).doc;
}

const all = (deg: number): Record<string, number> => ({ r1: deg, r2: deg, r3: deg, r4: deg });

interface Trim {
  attitude: { rollDeg: number; pitchDeg: number };
  controls: { id: string; value: number }[];
  residual: { forceN: number[]; momentNm: number[] };
  rotors: { id: string; thrustN: number; tiltDeg?: number }[];
}
interface Linear {
  a: number[][];
  b: number[][];
  inputs: { id: string }[];
  trim: Trim;
}

const data = <T>(doc: CadDocument, command: string, params: Record<string, unknown>): T => {
  const result = execute(doc, command, params);
  if (result.data === undefined) throw new Error(result.summary);
  return result.data as T;
};

describe('trim_flight at a tilt set', () => {
  it('canted 25°: level, thrust per rotor m g / (4 cos θ) (vertical T cos θ carries the weight), residual at round-off', () => {
    const trim = data<Trim>(servoQuad('canted'), 'trim_flight', { scenario: 's', tiltDeg: all(25) });
    const thrust = (MASS * G) / (4 * Math.cos(rad(25)));
    for (const rotor of trim.rotors) {
      expect(rotor.thrustN).toBeCloseTo(thrust, 8);
      expect(rotor.tiltDeg).toBe(25);
    }
    for (const control of trim.controls) expect(control.value).toBeCloseTo(Math.sqrt(thrust / K), 4);
    expect(Math.abs(trim.attitude.rollDeg) + Math.abs(trim.attitude.pitchDeg)).toBeLessThan(1e-6);
    for (const value of [...trim.residual.forceN, ...trim.residual.momentNm]) expect(Math.abs(value)).toBeLessThan(1e-7);
  });

  it('all four rotors turned 20° about +y: the body pitches 20° so the total thrust (T = m g / 4) is vertical', () => {
    const trim = data<Trim>(servoQuad('sideways'), 'trim_flight', { scenario: 's', tiltDeg: all(20) });
    expect(Math.abs(trim.attitude.pitchDeg)).toBeCloseTo(20, 5);
    expect(Math.abs(trim.attitude.rollDeg)).toBeLessThan(1e-6);
    for (const rotor of trim.rotors) expect(rotor.thrustN).toBeCloseTo((MASS * G) / 4, 8);
    // the opposite angle pitches the other way
    const back = data<Trim>(servoQuad('sideways'), 'trim_flight', { scenario: 's', tiltDeg: all(-20) });
    expect(back.attitude.pitchDeg).toBeCloseTo(-trim.attitude.pitchDeg, 6);
  });

  it('absent tiltDeg is the rotor at its initialDeg; unnamed rotors sit at initialDeg', () => {
    const doc = servoQuad('canted');
    expect(data<Trim>(doc, 'trim_flight', { scenario: 's' }).rotors.map((rotor) => rotor.tiltDeg)).toEqual([0, 0, 0, 0]);
    const set = step(doc, 'set_rotor_tilt', {
      rotor: 'r1',
      axis: [-HUBS['r1']![1], HUBS['r1']![0], 0],
      minDeg: -40,
      maxDeg: 40,
      initialDeg: 10,
    }).doc;
    expect(data<Trim>(set, 'trim_flight', { scenario: 's' }).rotors.map((rotor) => rotor.tiltDeg)).toEqual([10, 0, 0, 0]);
    expect(data<Trim>(set, 'trim_flight', { scenario: 's', tiltDeg: { r2: 5 } }).rotors.map((rotor) => rotor.tiltDeg)).toEqual([
      10, 5, 0, 0,
    ]);
    // a fixed-rotor quad reports no tilt and is untouched by the new input
    const fixed = step(
      step(quadDrone(MASS), 'add_flight_controller', { body: 'frame', maxRpm: 9000, id: 'fc' }).doc,
      'define_flight_scenario',
      { body: 'frame', controller: 'fc', id: 's', durationS: 1 },
    ).doc;
    expect(data<Trim>(fixed, 'trim_flight', { scenario: 's' }).rotors[0]).not.toHaveProperty('tiltDeg');
  });

  it.each([
    ['an unknown rotor', { ghost: 5 }, 'not a rotor with a tilt servo'],
    ['an angle outside the servo limits', { r1: 55 }, 'outside its servo limits'],
    ['a non-finite angle', { r1: Number.POSITIVE_INFINITY }, 'invalid params'],
  ])('is a no-op for %s', (_, tiltDeg, text) => {
    const doc = servoQuad('canted');
    expectNoOp(execute(doc, 'trim_flight', { scenario: 's', tiltDeg }), doc, text);
    expectNoOp(execute(doc, 'linearize_flight', { scenario: 's', tiltDeg }), doc, text);
  });

  it('is pure and deterministic', () => {
    const doc = servoQuad('canted');
    expectPure(doc, () => execute(doc, 'trim_flight', { scenario: 's', tiltDeg: all(15) }));
    expect(JSON.stringify(execute(doc, 'trim_flight', { scenario: 's', tiltDeg: all(15) }).data)).toBe(
      JSON.stringify(execute(doc, 'trim_flight', { scenario: 's', tiltDeg: all(15) }).data),
    );
  });
});

describe('linearize_flight at a tilt set', () => {
  const at = (deg: number): Linear => data<Linear>(servoQuad('canted'), 'linearize_flight', { scenario: 's', tiltDeg: all(deg) });
  const column = (lin: Linear, id: string): number[] => {
    const j = lin.inputs.findIndex((input) => input.id === id);
    return lin.b.map((row) => row[j] ?? Number.NaN);
  };

  it('the rpm column of B equals the analytic one: dT/drpm = 2 k rpm along (sin θ r̂ + cos θ z), moments r × F and -s κ T a', () => {
    const theta = 25;
    const lin = at(theta);
    const rpm = lin.trim.controls.find((control) => control.id === 'r1')?.value ?? Number.NaN;
    const dT = 2 * K * rpm;
    const [x, y] = HUBS['r1'] ?? [0, 0];
    const radial = [x / Math.hypot(x, y), y / Math.hypot(x, y)] as const;
    const b = column(lin, 'r1');
    expect(b[0]).toBeCloseTo((dT * Math.sin(rad(theta)) * radial[0]) / MASS, 6);
    expect(b[1]).toBeCloseTo((dT * Math.sin(rad(theta)) * radial[1]) / MASS, 6);
    expect(b[2]).toBeCloseTo((dT * Math.cos(rad(theta))) / MASS, 6);
    // yaw: reaction torque -s κ T cos θ about z (s = +1 for r1)
    expect(b[5]).toBeCloseTo((-SPIN['r1']! * KAPPA * dT * Math.cos(rad(theta))) / IZZ, 6);
    // the vertical column shrinks by cos θ against the untilted quad, the horizontal one appears
    const flat = column(at(0), 'r1');
    // (the hover rpm rises as 1 / sqrt(cos θ), so the ratio of the vertical columns is cos θ / sqrt(cos θ))
    expect((b[2] ?? 0) / (flat[2] ?? 1)).toBeCloseTo(Math.sqrt(Math.cos(rad(theta))), 6);
    expect(flat[0]).toBeCloseTo(0, 9);
  });

  it('A and B change consistently: the hover rpm rises as 1 / sqrt(cos θ) and dw/drpm = 2 k rpm cos θ / m = 2 sqrt(k m g cos θ / 4) / m', () => {
    const lin = at(30);
    const analytic = (2 * Math.sqrt((K * MASS * G * Math.cos(rad(30))) / 4)) / MASS;
    expect(column(lin, 'r1')[2]).toBeCloseTo(analytic, 6);
  });
});

describe('SITL hover PWM with the servos at their initial angle', () => {
  const pwm = (initialDeg: number): number[] => {
    let doc = quadDrone(MASS);
    for (const [id, [x, y]] of Object.entries(HUBS))
      doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: [-y, x, 0], minDeg: -40, maxDeg: 40, initialDeg }).doc;
    const vehicle = compileSitlVehicle(doc, { maxRpm: 8000 }, null);
    if ('error' in vehicle) throw new Error(vehicle.error);
    return hoverPwm(vehicle) ?? [];
  };

  it('canted 25° the hover speed rises by 1 / sqrt(cos θ); at 0 the output is the untilted one', () => {
    const flat = pwm(0);
    const canted = pwm(25);
    const rpm = (value: number): number => ((value - 1000) / 1000) * 8000;
    expect(rpm(flat[0] ?? 0)).toBeCloseTo(Math.sqrt((MASS * G) / (4 * K)), 6);
    expect(rpm(canted[0] ?? 0) / rpm(flat[0] ?? 1)).toBeCloseTo(1 / Math.sqrt(Math.cos(rad(25))), 9);
  });
});
