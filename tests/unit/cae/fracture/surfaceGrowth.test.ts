import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { surfaceBeta, type SolvedGeometry } from '@cae/fracture/kSolutions';
import { build, code, data, materialDoc, mm, relative, type Built } from './support';

const SURFACE = { kind: 'surface_semi_elliptical', a: mm(2), c: mm(4), t: mm(10), b: mm(50) };
const GEOMETRY: Extract<SolvedGeometry, { kind: 'surface_semi_elliptical' }> = {
  kind: 'surface_semi_elliptical',
  a: 0.002,
  c: 0.004,
  t: 0.01,
  b: 0.05,
};
const C = 1e-11;
const M = 3;

const surfaceCase = (
  growth: Record<string, unknown> = {},
  geometry: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Built =>
  build({
    geometry: { ...SURFACE, ...geometry },
    history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
    growth: { aInitial: mm(2), cInitial: mm(4), aDetectable: undefined, ...growth },
    extra,
  });

/** Independent explicit integration of (a, c) cycle blocks of 1 cycle with Paris at the deepest and surface points (tiny steps, RK2). */
function referenceLife(aTarget: number, sigma = 100): { cycles: number; a: number; c: number } {
  const rates = (a: number, c: number): [number, number] => {
    const k = (phi: number): number => surfaceBeta(GEOMETRY, a, c, phi) * sigma * Math.sqrt(Math.PI * a);
    return [C * k(Math.PI / 2) ** M, C * k(0) ** M];
  };
  let a = 0.002;
  let c = 0.004;
  let n = 0;
  while (a < aTarget) {
    const [ra, rc] = rates(a, c);
    const dn = Math.min((1e-4 * a) / ra, (1e-4 * c) / rc);
    const [ma, mc] = rates(a + (ra * dn) / 2, c + (rc * dn) / 2);
    a += ma * dn;
    c += mc * dn;
    n += dn;
  }
  return { cycles: n, a, c };
}

describe('surface-crack growth in a and c (Newman-Raju, Paris)', () => {
  it('grows depth and half length together and matches an independent small-step integration (0.2 %)', () => {
    const built = surfaceCase({ aTarget: mm(6) });
    const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
    expect(result['stopReason']).toBe('target');
    const reference = referenceLife(0.006);
    expect(relative(result['lifeCycles'] as number, reference.cycles)).toBeLessThan(0.002);
    expect(relative(result['aFinalM'] as number, 0.006)).toBeLessThan(1e-9);
    expect(relative(result['cFinalM'] as number, reference.c)).toBeLessThan(0.002);
    expect(result['cInitialM']).toBeCloseTo(0.004, 12);
    const curve = result['curve'] as Array<{ N: number; aM: number; cM: number }>;
    expect(curve.at(0)).toMatchObject({ N: 0, aM: 0.002, cM: 0.004 });
    expect(
      curve.every((point, index) => index === 0 || (point.N >= (curve[index - 1]?.N ?? 0) && point.cM >= (curve[index - 1]?.cM ?? 0))),
    ).toBe(true);
  });

  it('without a target the crack grows until a named stop (breakthrough / range / fracture) and stays inside the published range', () => {
    const built = surfaceCase();
    const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
    expect(['geometry_limit', 'fracture']).toContain(result['stopReason']);
    const a = result['aFinalM'] as number;
    const c = result['cFinalM'] as number;
    expect(a / c).toBeGreaterThanOrEqual(0.2 - 1e-9);
    expect(a / c).toBeLessThanOrEqual(2 + 1e-9);
    expect(a).toBeLessThanOrEqual(0.01 + 1e-12);
  });

  it('a high stress ends in fracture (K >= Kc at the deepest or surface point); a case already critical has life 0', () => {
    const loaded = build({
      geometry: SURFACE,
      history: { data: { form: 'blocks', rows: [{ max: 1500, min: 0, cycles: 1 }] } },
      growth: { aInitial: mm(2), cInitial: mm(4) },
    });
    const critical = data(execute(loaded.doc, 'compute_crack_growth', { caseId: loaded.caseId }));
    expect(critical).toMatchObject({ stopReason: 'initial_critical', lifeCycles: 0 });
    const moderate = build({
      geometry: SURFACE,
      history: { data: { form: 'blocks', rows: [{ max: 400, min: 0, cycles: 1 }] } },
      growth: { aInitial: mm(2), cInitial: mm(4) },
    });
    expect(data(execute(moderate.doc, 'compute_crack_growth', { caseId: moderate.caseId }))['stopReason']).toBe('fracture');
  });

  it('a target at or below the start has life 0 and stop target; a tiny rate runs out at 1e8 cycles; an arrested crack has infinite life', () => {
    const atStart = surfaceCase({ aTarget: mm(2) });
    expect(data(execute(atStart.doc, 'compute_crack_growth', { caseId: atStart.caseId }))).toMatchObject({
      stopReason: 'target',
      lifeCycles: 0,
    });
    const tiny = execute(materialDoc(), 'add_material_model', {
      material: 'dt_test',
      id: 'tiny',
      model: { kind: 'da_dn_paris', C: 1e-17, m: 3, units: 'm/cycle|MPa*m^0.5', conditions: {} },
      basis: 'company',
      source: { citation: 'test' },
    });
    const runout = build({ doc: tiny.document, growthModelId: 'tiny', geometry: SURFACE, growth: { aInitial: mm(2), cInitial: mm(4) } });
    expect(data(execute(runout.doc, 'compute_crack_growth', { caseId: runout.caseId }))).toMatchObject({
      stopReason: 'runout',
      lifeCycles: 1e8,
    });
    const slow = execute(materialDoc(), 'add_material_model', {
      material: 'dt_test',
      id: 'slow',
      model: { kind: 'da_dn_paris', C: 1e-16, m: 3, dKth: 100, units: 'm/cycle|MPa*m^0.5', conditions: {} },
      basis: 'company',
      source: { citation: 'test' },
    });
    const arrest = build({ doc: slow.document, growthModelId: 'slow', geometry: SURFACE, growth: { aInitial: mm(2), cInitial: mm(4) } });
    expect(data(execute(arrest.doc, 'compute_crack_growth', { caseId: arrest.caseId }))).toMatchObject({
      stopReason: 'arrest',
      lifeCycles: Number.POSITIVE_INFINITY,
    });
  });

  it('refusals: cInitial missing or out of the published range, retardation on a surface crack, inspection interval', () => {
    const noC = surfaceCase();
    const base = build({ geometry: SURFACE });
    const params = {
      name: 'g',
      crackId: base.crackId,
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: base.historyId, scale: 1 }],
    };
    const missing = execute(base.doc, 'create_crack_growth_case', { ...params, growth: { aInitial: mm(2) } });
    expect(code(missing)).toBe('FRC_CASE_INVALID');
    expect(missing.document).toBe(base.doc);
    expect(code(execute(base.doc, 'create_crack_growth_case', { ...params, growth: { aInitial: mm(2), cInitial: mm(40) } }))).toBe(
      'FRC_K_SOLUTION_OUT_OF_RANGE',
    );
    expect(
      code(
        execute(base.doc, 'create_crack_growth_case', {
          ...params,
          growth: { aInitial: mm(2), cInitial: mm(4) },
          retardation: { kind: 'wheeler', exponent: 2, source: 'x', plasticZone: 'plane_stress' },
        }),
      ),
    ).toBe('FRC_RETARDATION_INVALID');
    expect(code(execute(noC.doc, 'compute_inspection_interval', { caseId: noC.caseId }))).toBe('FRC_SURFACE_INTERVAL_UNSUPPORTED');
    const check = data(execute(noC.doc, 'check_damage_tolerance', { caseId: noC.caseId }));
    expect(check['status']).not.toBe('pass');
    expect((check['items'] as Array<{ code: string }>).map((entry) => entry.code)).toContain('FRC_K_SOLUTION_UNCONFIRMED');
  });

  it('flags the unconfirmed K and the missing ligament check; the fracture stop follows residualStrengthStress; no aCriticalM at fixed c', () => {
    const built = build({
      geometry: SURFACE,
      history: { data: { form: 'blocks', rows: [{ max: 400, min: 0, cycles: 1 }] } },
      growth: { aInitial: mm(2), cInitial: mm(4) },
    });
    const peak = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
    const codes = (peak['items'] as Array<{ code: string }>).map((entry) => entry.code);
    expect(codes).toEqual(expect.arrayContaining(['FRC_K_SOLUTION_UNCONFIRMED', 'FRC_NET_SECTION_NOT_CHECKED']));
    expect(peak).toMatchObject({ unverified: true, aCriticalM: null, stopReason: 'fracture' });
    const low = build({
      geometry: SURFACE,
      history: { data: { form: 'blocks', rows: [{ max: 400, min: 0, cycles: 1 }] } },
      growth: { aInitial: mm(2), cInitial: mm(4) },
      extra: { residualStrengthStress: { value: 100, unit: 'MPa' } },
    });
    const relaxed = data(execute(low.doc, 'compute_crack_growth', { caseId: low.caseId }));
    expect(relaxed['stopReason']).not.toBe('fracture');
    expect(relaxed['lifeCycles'] as number).toBeGreaterThan(peak['lifeCycles'] as number);
  });

  it('residual strength of a surface crack uses the larger of the surface and deepest point (surface governs near a/c = 1), flags unverified and the ligament', () => {
    const built = build({
      geometry: { ...SURFACE, a: mm(2), c: mm(2) },
      history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
      growth: { aInitial: mm(2), cInitial: mm(2) },
    });
    const result = data(execute(built.doc, 'compute_residual_strength', { caseId: built.caseId, sizes: [mm(2)] }));
    const deepest = surfaceBeta(GEOMETRY, 0.002, 0.002, Math.PI / 2);
    const surface = surfaceBeta(GEOMETRY, 0.002, 0.002, 0);
    expect(surface).toBeGreaterThan(deepest);
    const row = (result['curve'] as Array<{ sigmaKMPa: number }>)[0];
    expect(relative(row?.sigmaKMPa ?? 0, 60 / (surface * Math.sqrt(Math.PI * 0.002)))).toBeLessThan(1e-9);
    expect(result['unverified']).toBe(true);
    expect((result['items'] as Array<{ code: string }>).map((entry) => entry.code)).toContain('FRC_NET_SECTION_NOT_CHECKED');
  });

  it('compute_crack_growth warns when a/t > 0.8 at the end', () => {
    const built = surfaceCase({ aTarget: mm(9) });
    const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
    expect((result['items'] as Array<{ code: string }>).map((entry) => entry.code)).toContain('FRC_K_SOLUTION_ACCURACY');
  });
});
