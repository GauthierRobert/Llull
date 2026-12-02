/** PHY-16 PRC-b: the pure secant of the inherent-strain calibration and the am_calibration_step command (plan, update, refusals, purity). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { calibrationStep, MAX_CALIBRATION_SOLVES, type CalibrationTrial } from '@cae/process/calibration';
import { amBar, must } from './support';

const BOUNDS = { min: -0.01, max: 0.01 };
const base = { target: 0.02, bounds: BOUNDS, tolerance: 1e-3 };
/** Drive the secant on a response `u(s)`: the trials it asks for, then its end. */
function drive(response: (scale: number) => number, input = base): { trials: CalibrationTrial[]; end: ReturnType<typeof calibrationStep> } {
  const trials: CalibrationTrial[] = [];
  for (;;) {
    const step = calibrationStep({ ...input, trials });
    if (step.kind !== 'solve') return { trials, end: step };
    trials.push({ scale: step.scale, value: response(step.scale) });
  }
}

describe('calibrationStep', () => {
  it('asks first for half the bound of larger magnitude', () => {
    expect(calibrationStep({ ...base, trials: [] })).toEqual({ kind: 'solve', scale: 0.005, iteration: 1 });
    expect(calibrationStep({ ...base, bounds: { min: -0.01, max: 0.004 }, trials: [] })).toMatchObject({ scale: -0.005 });
  });

  it('lands on the root of a linear response with the second solve (the origin is the free first point)', () => {
    const { trials, end } = drive((s) => 8 * s);
    expect(trials).toHaveLength(2);
    expect(end).toMatchObject({ kind: 'done', iterations: 2 });
    if (end.kind === 'done') expect(end.scale).toBeCloseTo(0.0025, 12);
  });

  it('is done at once when the first solve already matches, with the signed residual', () => {
    const end = calibrationStep({ ...base, trials: [{ scale: 0.005, value: 0.02001 }] });
    expect(end).toMatchObject({ kind: 'done', scale: 0.005, iterations: 1 });
    if (end.kind === 'done') expect(end.residual).toBeCloseTo(1e-5, 12);
  });

  it('converges a mildly nonlinear response (layer activation on the deformed stack) in at most 4 solves', () => {
    const { trials, end } = drive((s) => 8 * s + 300 * s * s);
    expect(end.kind).toBe('done');
    expect(trials.length).toBeLessThanOrEqual(4);
  });

  it('solves once AT the bound before refusing a root beyond it', () => {
    const far = { ...base, target: 0.2 };
    const { trials, end } = drive((s) => 8 * s, far);
    expect(trials.map((t) => t.scale)).toEqual([0.005, 0.01]);
    expect(end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_OUT_OF_BOUNDS' });
  });

  it('refuses a negative root when the bounds start at zero after one solve', () => {
    const { trials, end } = drive((s) => 8 * s, { ...base, target: -0.02, bounds: { min: 0, max: 0.01 } });
    expect(trials).toHaveLength(1);
    expect(end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_OUT_OF_BOUNDS' });
  });

  it('refuses a probe that does not respond', () => {
    const { end } = drive(() => 0);
    expect(end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_NO_SENSITIVITY' });
  });

  it('refuses after the solve cap and when the secant makes no progress', () => {
    const wobble = drive((s) => 8 * s * (1 + 0.5 * Math.sin(1e4 * s)), { ...base, tolerance: 1e-9 });
    expect(wobble.end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_NOT_CONVERGED' });
    expect(wobble.trials.length).toBeLessThanOrEqual(MAX_CALIBRATION_SOLVES);
    const stall = calibrationStep({ ...base, tolerance: 1e-15, trials: [{ scale: 0.005, value: 0.02 - 1e-15 }] });
    expect(stall).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_NOT_CONVERGED' });
  });

  it('keeps every solved scale inside bounds that exclude zero (the midpoint first)', () => {
    for (const bounds of [
      { min: -0.005, max: -0.003 },
      { min: 0.003, max: 0.005 },
    ]) {
      const { trials, end } = drive((s) => 8 * s, { ...base, target: 0.032, bounds });
      expect(trials[0]?.scale).toBeCloseTo((bounds.min + bounds.max) / 2, 12);
      for (const trial of trials) {
        expect(trial.scale).toBeGreaterThanOrEqual(bounds.min);
        expect(trial.scale).toBeLessThanOrEqual(bounds.max);
      }
      expect(end.kind).toBe(bounds.min > 0 ? 'done' : 'refused');
    }
  });

  it('never asks a scale twice on a non-monotone response and says so (root bracketed inside the bounds)', () => {
    const table = new Map([
      [0.005, 0.4],
      [0.01, 1.2],
      [0.00875, 1.5],
    ]);
    const { trials, end } = drive((s) => table.get(Number(s.toPrecision(6))) ?? Number.NaN, { ...base, target: 1 });
    expect(trials.map((t) => t.scale)).toEqual([0.005, 0.01, 0.00875]);
    expect(end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_NOT_CONVERGED' });
    expect(end.kind === 'refused' && end.message).toContain('non-monotone');
  });

  it.each([
    [{ min: 0.003, max: 0.005 }, 0.016],
    [{ min: -0.005, max: -0.003 }, -0.016],
  ])('a linear response whose root lies outside bounds %j that exclude zero is OUT_OF_BOUNDS, not non-monotone', (bounds, target) => {
    // u = 8 s: the root 0.002 / -0.002 is outside; every solved reading overshoots the target, nothing inside the bounds undershoots it
    const { trials, end } = drive((s) => 8 * s, { ...base, target, bounds });
    expect(trials.every((t) => t.scale >= bounds.min && t.scale <= bounds.max)).toBe(true);
    expect(end).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_OUT_OF_BOUNDS' });
  });

  it('with 0 as a bound the origin still undershoots: a reading past the target at a solved bound is non-monotone; the message quotes the bound reading', () => {
    const bounds = { min: 0, max: 0.01 };
    const nonMonotone = calibrationStep({
      ...base,
      target: 1,
      bounds,
      trials: [
        { scale: 0.01, value: 1.2 },
        { scale: 0.006, value: 1.5 },
      ],
    });
    expect(nonMonotone).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_NOT_CONVERGED' });
    const short = calibrationStep({
      ...base,
      target: 1,
      bounds,
      trials: [
        { scale: 0.01, value: 0.5 },
        { scale: 0.006, value: 0.2 },
      ],
    });
    expect(short).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_OUT_OF_BOUNDS' });
    expect(short.kind === 'refused' && short.message).toContain('reading 0.5 at that bound');
  });

  it('refuses at once, with no solve at the origin, a root beyond a bound equal to zero', () => {
    const step = calibrationStep({ ...base, target: -0.02, bounds: { min: 0, max: 0.01 }, trials: [{ scale: 0.005, value: 0.04 }] });
    expect(step).toMatchObject({ kind: 'refused', code: 'PRC_CALIBRATION_OUT_OF_BOUNDS' });
  });
});

const probed = (type: 'u_z' | 'u_mag' | 'temperature' = 'u_z'): { doc: CadDocument; analysisId: string; probeId: string } => {
  const bar = amBar({ release: true });
  const added = must(bar.doc, 'add_result_probe', { analysisId: bar.analysisId, name: 'tip', point: [4, 1, 0], quantity: type });
  return { doc: added.doc, analysisId: bar.analysisId, probeId: added.affected[0] ?? '' };
};
const params = (fixture: { analysisId: string; probeId: string }, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  analysisId: fixture.analysisId,
  measured: { probe: fixture.probeId, value: 20, unit: 'um', source: 'coupon C-1, CMM' },
  fit: 'scalar',
  bounds: BOUNDS,
  ...extra,
});
const refuse = (doc: CadDocument, input: Record<string, unknown>, code: string): void => {
  const result = execute(doc, 'am_calibration_step', input);
  expect(result.rejected, result.summary).toBe(true);
  expect(result.error?.code).toBe(code);
  expect(result.document).toBe(doc);
  expect(result.affected).toEqual([]);
};

describe('am_calibration_step', () => {
  it('plans the first solve: the strain of the first scale along the ratios, the probe and the last phase, converting the unit', () => {
    const fixture = probed();
    const result = execute(fixture.doc, 'am_calibration_step', params(fixture, { ratios: { exx: 1, eyy: 0.5, ezz: 0 } }));
    expect(result.rejected).not.toBe(true);
    expect(result.affected).toEqual([]);
    expect(result.data).toMatchObject({
      action: 'solve',
      scale: 0.005,
      strain: { exx: 0.005, eyy: 0.0025, ezz: 0 },
      probeId: fixture.probeId,
      phase: 'cut_plate',
      iteration: 1,
    });
  });

  it('reports the fit, never stores it, and is pure', () => {
    const fixture = probed();
    const before = JSON.stringify(fixture.doc);
    const result = execute(
      fixture.doc,
      'am_calibration_step',
      params(fixture, { phase: 'build', trials: [{ scale: 0.005, value: 0.0200004 }] }),
    );
    expect(JSON.stringify(fixture.doc)).toBe(before);
    expect(result.document).toBe(fixture.doc);
    const data = result.data as Record<string, unknown> & {
      fitted: Record<string, number>;
      store: { command: string; params: Record<string, unknown> };
    };
    expect(data).toMatchObject({ action: 'done', iterations: 1, unverified: true, reviewRequired: true, fit: 'scalar' });
    expect(data.fitted).toEqual({ exx: 0.005, eyy: 0.005, ezz: 0.005 });
    expect(data.residual).toMatchObject({ unit: 'mm' });
    expect(data.store).toMatchObject({ command: 'set_inherent_strain', params: { analysisId: fixture.analysisId, calibrated: true } });
    expect(String(data.store.params['source'])).toContain('coupon C-1, CMM');
    expect(result.summary).toContain('not stored');
    const kept = execute(fixture.doc, data.store.command, data.store.params);
    expect(kept.rejected).not.toBe(true);
  });

  it('refuses orthotropic_xy: two unknowns, one measurement', () => {
    const fixture = probed();
    refuse(fixture.doc, params(fixture, { fit: 'orthotropic_xy' }), 'PRC_CALIBRATION_UNDERDETERMINED');
  });

  it('refuses a bad probe, source, unit, value, bounds, ratios, tolerance, phase and trials', () => {
    const fixture = probed();
    const measured = (patch: Record<string, unknown>): Record<string, unknown> =>
      params(fixture, { measured: { probe: fixture.probeId, value: 20, unit: 'um', source: 's', ...patch } });
    const invalid = 'PRC_CALIBRATION_INPUT_INVALID';
    refuse(fixture.doc, measured({ probe: 'nope' }), invalid);
    refuse(fixture.doc, measured({ source: '  ' }), invalid);
    refuse(fixture.doc, measured({ unit: 'MPa' }), invalid);
    refuse(fixture.doc, measured({ value: 0 }), invalid);
    refuse(fixture.doc, params(fixture, { bounds: { min: 0.01, max: 0.01 } }), invalid);
    refuse(fixture.doc, params(fixture, { bounds: { min: 0, max: 0.2 } }), invalid);
    refuse(fixture.doc, params(fixture, { ratios: { exx: 0, eyy: 0, ezz: 0 } }), invalid);
    refuse(fixture.doc, params(fixture, { tolerance: 0.9 }), invalid);
    refuse(fixture.doc, params(fixture, { phase: 'unknown' }), invalid);
    const temperature = probed('temperature');
    refuse(temperature.doc, params(temperature), invalid);
    const magnitude = probed('u_mag');
    refuse(magnitude.doc, params(magnitude, { measured: { probe: magnitude.probeId, value: -20, unit: 'um', source: 's' } }), invalid);
  });

  it('refuses other cases and a case without set-up, and the convergence refusals through trials', () => {
    const fixture = probed();
    refuse(fixture.doc, params(fixture, { analysisId: 'nope' }), 'FEA_ANALYSIS_NOT_FOUND');
    const bare = amBar({ setup: false });
    refuse(bare.doc, params({ analysisId: bare.analysisId, probeId: 'p' }), 'PRC_BUILD_SETUP_MISSING');
    const trials = (value: number): Record<string, unknown> => params(fixture, { trials: [{ scale: 0.005, value }] });
    refuse(fixture.doc, trials(0), 'PRC_CALIBRATION_NO_SENSITIVITY');
    refuse(
      fixture.doc,
      params(fixture, {
        trials: [
          { scale: 0.01, value: 0.0001 },
          { scale: 0.01, value: 0.0002 },
        ],
      }),
      'PRC_CALIBRATION_INPUT_INVALID',
    );
    refuse(fixture.doc, params(fixture, { trials: [{ scale: 0, value: 0.0001 }] }), 'PRC_CALIBRATION_INPUT_INVALID');
    refuse(
      fixture.doc,
      params(fixture, { trials: [{ scale: 0.01, value: 0.001 }], bounds: { min: 0, max: 0.01 } }),
      'PRC_CALIBRATION_OUT_OF_BOUNDS',
    );
  });
});
