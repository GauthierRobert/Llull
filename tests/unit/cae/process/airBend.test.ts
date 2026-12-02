/** PHY-16 §13.5.1: the fibre-averaged closed form of a 3-point air bend (pure math), against the local pure-bending form of springback.ts. */
import { describe, expect, it } from 'vitest';
import { solveAirBend, type AirBendSection } from '@cae/process/airBend';
import {
  bendingMoment,
  effectiveProperties,
  effectiveTangent,
  formedRadius,
  gardinerRatio,
  loadingParameter,
} from '@cae/process/springback';

/** Test inputs (plane-strain-like effective values of a 2 mm strip, not a material claim). */
const [T, E, Y] = [2, 70000, 300];
const ky = (2 * Y) / (E * T);
const offsets = (from: number, to: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
const section = (patch: Partial<AirBendSection> = {}): AirBendSection => ({
  thickness: T,
  E,
  Y,
  tangent: 0,
  punchToSupport: 30,
  offsets: offsets(0, 6, 13),
  ...patch,
});
const solved = (result: ReturnType<typeof solveAirBend>): Extract<ReturnType<typeof solveAirBend>, { kind: 'solved' }> => {
  if (result.kind !== 'solved') throw new Error(`expected solved, got ${result.kind}`);
  return result;
};

describe('bendingMoment', () => {
  it('is elastic E I k below first yield and the hand value 1.375 My at k = 2 k_y (EPP: 1.5 My (1 - 1/12))', () => {
    expect(bendingMoment(0.5 * ky, T, E, Y)).toBeCloseTo(0.5 * ((Y * T * T) / 6), 12);
    expect(bendingMoment(ky, T, E, Y)).toBeCloseTo((Y * T * T) / 6, 12);
    expect(bendingMoment(2 * ky, T, E, Y)).toBeCloseTo(1.375 * ((Y * T * T) / 6), 12);
  });
  it('with hardening is above the EPP moment past yield and continuous at k_y', () => {
    expect(bendingMoment(ky, T, E, Y, 5000)).toBeCloseTo(bendingMoment(ky, T, E, Y), 9);
    expect(bendingMoment(3 * ky, T, E, Y, 5000)).toBeGreaterThan(bendingMoment(3 * ky, T, E, Y));
  });
});

describe('solveAirBend', () => {
  it('constant moment (span 1e12 mm) reduces to the local form: R_f = formedRadius(R_i), ratio = 4u^3 - 3u + 1', () => {
    const radius = 20;
    const result = solved(solveAirBend(section({ punchToSupport: 1e12 }), radius));
    const released = result.released;
    expect(Math.abs(result.loaded.radius / radius - 1)).toBeLessThan(1e-6);
    expect(Math.abs(released.radius / formedRadius(radius, T, E, Y) - 1)).toBeLessThan(1e-5);
    const u = loadingParameter(radius, T, E, Y);
    expect(radius / released.radius).toBeCloseTo(gardinerRatio(u), 5);
    expect(result.peakCurvature).toBeCloseTo(1 / radius, 6);
  });

  it('constant moment with linear hardening reduces to the (1 - r)(4u^3 - 3u + 1) local form', () => {
    const [radius, tangent] = [15, 4000];
    const result = solved(solveAirBend(section({ punchToSupport: 1e12, tangent }), radius));
    expect(Math.abs(result.released.radius / formedRadius(radius, T, E, Y, tangent) - 1)).toBeLessThan(1e-5);
    expect(radius / result.released.radius).toBeCloseTo(gardinerRatio(loadingParameter(radius, T, E, Y), tangent / E), 5);
  });

  it('hand case: a 0.02 mm fibre at the punch with peak curvature 2 k_y releases to 0.3125 k_y... R_i/R_f = 1 - 1.375/2 -> 0.3125 k0', () => {
    // k0 = 2 k_y: M0 = 1.375 My, unloading 1.375 k_y, k_f = 0.625 k_y = 0.3125 k0; the 0.02 mm fibre sees a 0.07 % moment drop
    const result = solved(solveAirBend(section({ offsets: [0, 0.01, 0.02] }), 1 / (2 * ky)));
    expect(Math.abs(result.released.radius * 0.3125 * (2 * ky) - 1)).toBeLessThan(2e-3);
  });

  it('moment gradient: a fibre whose fitted formed radius is above the elastic-limit radius of the local form (which then does not yield) still yields at the punch line', () => {
    const radius = 250;
    expect(formedRadius(radius, T, E, Y)).toBe(Infinity);
    const air = solved(solveAirBend(section({ offsets: offsets(0, 6, 13) }), radius));
    expect(Math.abs(air.loaded.radius / radius - 1)).toBeLessThan(1e-6);
    expect(air.peakCurvature).toBeGreaterThan(ky);
    expect(air.peakCurvature).toBeGreaterThan(1 / radius);
    expect(air.released.radius).toBeGreaterThan(radius);
    expect(air.released.angleRad).toBeLessThan(air.loaded.angleRad);
  });

  it('a fibre away from the punch line (offsets 4..10 mm) is calibrated on its own gradient', () => {
    const air = solved(solveAirBend(section({ offsets: offsets(4, 10, 13) }), 200));
    expect(air.peakMoment).toBeGreaterThan(bendingMoment(ky, T, E, Y));
    expect(air.peakMoment).toBeLessThan(1.5 * ((Y * T * T) / 6));
  });

  it('is deterministic and pure on its input', () => {
    const input = section();
    const copy = JSON.stringify(input);
    expect(solveAirBend(input, 25)).toEqual(solveAirBend(input, 25));
    expect(JSON.stringify(input)).toBe(copy);
  });

  it('elastic limit: a loaded radius above the first-yield one does not yield', () => {
    expect(solveAirBend(section({ offsets: offsets(0, 6, 13) }), 5000).kind).toBe('elastic');
  });

  it('refuses a radius tighter than the section can bend and malformed sections', () => {
    expect(solveAirBend(section(), 0.2)).toMatchObject({ kind: 'unreachable' });
    expect(solveAirBend(section({ offsets: [0, 1] }), 20).kind).toBe('fit_failed');
    expect(solveAirBend(section({ offsets: [0, 2, 1, 3] }), 20).kind).toBe('fit_failed');
    expect(solveAirBend(section({ offsets: offsets(0, 40, 9) }), 20).kind).toBe('fit_failed');
    expect(solveAirBend(section({ tangent: -1 }), 20).kind).toBe('fit_failed');
    expect(solveAirBend(section(), -3).kind).toBe('fit_failed');
  });

  it('hardening places the curvature the EPP beam cannot: a small tangent modulus recovers the local form on the suite fibre (R 17.9 mm over [0, 3])', () => {
    const { E: Ep, Y: Yp } = effectiveProperties(70000, 300, 0.33, 'plane_strain');
    const tangent = effectiveTangent(70000, 100, 0.33, 'plane_strain');
    const base = { E: Ep, Y: Yp, offsets: offsets(0, 3, 7) };
    const radius = 17.89;
    expect(solveAirBend(section({ ...base, tangent: 0 }), radius).kind).toBe('unreachable');
    const air = solved(solveAirBend(section({ ...base, tangent }), radius));
    const local = formedRadius(radius, T, Ep, Yp, tangent);
    expect(Math.abs(air.released.radius / local - 1)).toBeLessThan(0.02);
    expect(air.peakMoment / (Yp * T * T * 0.25)).toBeGreaterThan(1);
    expect(1 / air.peakCurvature).toBeLessThan(radius);
  });

  it('with hardening the only limit is the punch-line radius T/2 of the curvature bracket', () => {
    const result = solveAirBend(section({ tangent: 500, offsets: offsets(0, 3, 7) }), 0.5);
    expect(result.kind).toBe('unreachable');
    if (result.kind === 'unreachable') {
      expect(result.tightestRadius).toBeGreaterThan(0.5);
      expect(result.tightestRadius).toBeLessThan(T);
    }
  });

  it('the elastic-perfectly plastic tightest radius varies by under 4 % over 4..61 fibre nodes (the circle fit weights the nodes; 80.9 .. 83.5 mm, was 78.0 .. 81.2 mm with a uniform first interval)', () => {
    const tightest = [4, 7, 13, 31, 61].map((count) => {
      const result = solveAirBend(section({ offsets: offsets(0, 3, count) }), 1);
      if (result.kind !== 'unreachable') throw new Error(result.kind);
      return result.tightestRadius;
    });
    expect((Math.max(...tightest) - Math.min(...tightest)) / Math.min(...tightest)).toBeLessThan(0.04);
  });
});
