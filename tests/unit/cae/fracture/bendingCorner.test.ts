import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { newmanRajuCornerF, newmanRajuF, newmanRajuH, solvedGeometry, surfaceBeta } from '@cae/fracture/kSolutions';
import { build, code, data, mm, relative } from './support';

const SURFACE = { kind: 'surface_semi_elliptical', a: mm(3), c: mm(6), t: mm(10), b: mm(50) } as const;
const CORNER = { kind: 'corner_quarter_elliptical', a: mm(3), c: mm(6), t: mm(10), b: mm(100) } as const;
const K = (geometry: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  data(execute(build().doc, 'stress_intensity', { geometry, stress: { value: 100, unit: 'MPa' }, ...extra }));

describe('Newman-Raju bending multiplier H (a/c <= 1)', () => {
  it('is 1 for a vanishing crack and equals H2 = 1 + G1 a/t + G2 (a/t)^2 at the deepest point', () => {
    expect(newmanRajuH(0.5, 0, Math.PI / 2)).toBeCloseTo(1, 12);
    const g1 = -1.22 - 0.12 * 1;
    const g2 = 0.55 - 1.05 + 0.47;
    expect(newmanRajuH(1, 0.5, Math.PI / 2)).toBeCloseTo(1 + g1 * 0.5 + g2 * 0.25, 12);
  });

  it('equals H1 = 1 - 0.34 a/t - 0.11 (a/c)(a/t) at the surface point', () => {
    expect(newmanRajuH(0.5, 0.4, 0)).toBeCloseTo(1 - 0.34 * 0.4 - 0.11 * 0.5 * 0.4, 12);
  });

  it('stress_intensity with loading bending is H times the tension K at every front angle', () => {
    const tension = K(SURFACE, { phiDeg: 90 });
    const bending = K({ ...SURFACE, loading: 'bending' }, { phiDeg: 90 });
    const h = newmanRajuH(0.5, 0.3, Math.PI / 2);
    expect(relative(bending['KMPaSqrtM'] as number, (tension['KMPaSqrtM'] as number) * h)).toBeLessThan(1e-12);
    const front = bending['front'] as Array<{ phiDeg: number; KMPaSqrtM: number }>;
    const base = tension['front'] as Array<{ phiDeg: number; KMPaSqrtM: number }>;
    expect(front.length).toBe(13);
    front.forEach((point, index) => {
      const ratio = point.KMPaSqrtM / (base[index]?.KMPaSqrtM ?? 1);
      expect(relative(ratio, newmanRajuH(0.5, 0.3, (point.phiDeg * Math.PI) / 180))).toBeLessThan(1e-12);
    });
  });

  it('refuses bending with a/c > 1 and an unknown loading (no-op)', () => {
    const doc = build().doc;
    const wide = execute(doc, 'define_crack', { name: 'b', geometry: { ...SURFACE, a: mm(8), c: mm(4), loading: 'bending' } });
    expect(code(wide)).toBe('FRC_CRACK_INVALID');
    expect(wide.document).toBe(doc);
    expect(wide.affected).toEqual([]);
    expect(code(execute(doc, 'define_crack', { name: 'b', geometry: { ...SURFACE, loading: 'torsion' } }))).toBe('CMD_INVALID_PARAMS');
    expect(execute(doc, 'define_crack', { name: 'ok', geometry: { ...SURFACE, a: mm(8), c: mm(4) } }).affected.length).toBe(1);
  });
});

describe('Newman-Raju corner crack (a/c <= 1, tension)', () => {
  it('F at the depth point of a quarter circle with a/t = 0 is 1.05 g2 = 1.05 x 1.08', () => {
    expect(newmanRajuCornerF(1, 0, 0, Math.PI / 2)).toBeCloseTo(1.05 * 1.08, 12);
    expect(newmanRajuCornerF(1, 0, 0, 0)).toBeCloseTo(1.05 * 1.08, 12);
  });

  it('finite-width factor is the 1984 polynomial: lambda = 0.36 gives 1.696289536 (not the centre-crack secant)', () => {
    const ratio = newmanRajuCornerF(1, 0.64, 0.45, Math.PI / 2) / newmanRajuCornerF(1, 0.64, 0, Math.PI / 2);
    expect(ratio).toBeCloseTo(1.696289536, 8);
  });

  it('is a surface-kind solved geometry with b = W and shares Q and the growth path of the surface crack', () => {
    const solved = solvedGeometry(CORNER);
    expect(solved).toMatchObject({ kind: 'surface_semi_elliptical', site: 'corner', b: 0.1, a: 0.003 });
    if (typeof solved === 'string' || solved.kind !== 'surface_semi_elliptical') throw new Error('not solved');
    const q = 1 + 1.464 * 0.5 ** 1.65;
    expect(surfaceBeta(solved, 0.003, 0.006, Math.PI / 2)).toBeCloseTo(newmanRajuCornerF(0.5, 0.3, 0.06, Math.PI / 2) / Math.sqrt(q), 12);
    expect(newmanRajuF(0.5, 0.3, 0.03, Math.PI / 2)).toBeGreaterThan(0);
  });

  it('stress_intensity returns a 0..90 degree front and refuses phi > 90, a/c > 1 and c/W >= 0.5', () => {
    const result = K(CORNER);
    const front = result['front'] as Array<{ phiDeg: number }>;
    expect(front.map((point) => point.phiDeg)).toEqual([0, 15, 30, 45, 60, 75, 90]);
    expect(result['validity']).toMatchObject({ inRange: true });
    expect(code(execute(build().doc, 'stress_intensity', { geometry: CORNER, stress: { value: 100, unit: 'MPa' }, phiDeg: 120 }))).toBe(
      'FRC_PARAMS_INVALID',
    );
    const doc = build().doc;
    expect(code(execute(doc, 'define_crack', { name: 'x', geometry: { ...CORNER, a: mm(8), c: mm(4) } }))).toBe('FRC_CRACK_INVALID');
    expect(code(execute(doc, 'define_crack', { name: 'x', geometry: { ...CORNER, b: mm(10) } }))).toBe('FRC_CRACK_INVALID');
  });
});

describe('bending with deep cracks', () => {
  it('reports crack-face closure when H2 < 0 makes K negative (a/c = 1, a/t = 0.8)', () => {
    const deep = { ...SURFACE, a: mm(8), c: mm(8), loading: 'bending' };
    const result = K(deep, { phiDeg: 90 });
    expect(result['KMPaSqrtM'] as number).toBeLessThan(0);
    expect(JSON.stringify(result['items'])).toContain('FRC_K_NEGATIVE_CRACK_CLOSED');
    expect(JSON.stringify(K(SURFACE)['items'])).not.toContain('FRC_K_NEGATIVE_CRACK_CLOSED');
  });
});

describe('growth of bending and corner cracks', () => {
  for (const [label, geometry] of [
    ['bending surface', { ...SURFACE, loading: 'bending' }],
    ['corner', CORNER],
  ] as const) {
    it(`${label} crack grows in a and c until a named stop and stays inside a/c <= 1`, () => {
      const built = build({
        geometry,
        history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
        growth: { aInitial: mm(3), cInitial: mm(6), aDetectable: undefined, aTarget: mm(5) },
      });
      const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
      expect(result['stopReason']).toBe('target');
      expect(result['cFinalM'] as number).toBeGreaterThan(0.006);
      expect((result['aFinalM'] as number) / (result['cFinalM'] as number)).toBeLessThanOrEqual(1 + 1e-9);
      expect(result['unverified']).toBe(true);
    });
  }

  it('a bending crack lives longer than the same tension crack (H < 1)', () => {
    const life = (geometry: Record<string, unknown>): number => {
      const built = build({
        geometry,
        history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
        growth: { aInitial: mm(3), cInitial: mm(6), aDetectable: undefined, aTarget: mm(5) },
      });
      return data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }))['lifeCycles'] as number;
    };
    expect(life({ ...SURFACE, loading: 'bending' })).toBeGreaterThan(life(SURFACE));
  });

  it('a corner crack needs cInitial within a/c <= 1 (FRC_K_SOLUTION_OUT_OF_RANGE, no case created)', () => {
    const base = build({ geometry: CORNER, growth: { aInitial: mm(3), cInitial: mm(6) } });
    const refused = execute(base.doc, 'create_crack_growth_case', {
      name: 'bad',
      crackId: base.crackId,
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: base.historyId, scale: 1 }],
      growth: { aInitial: mm(6), cInitial: mm(3) },
    });
    expect(code(refused)).toBe('FRC_K_SOLUTION_OUT_OF_RANGE');
    expect(refused.document).toBe(base.doc);
  });
});
