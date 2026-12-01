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

  it('refuses a/c > 2 in bending and an unknown loading (no-op); accepts a/c in (1, 2]', () => {
    const doc = build().doc;
    const tall = execute(doc, 'define_crack', { name: 'b', geometry: { ...SURFACE, a: mm(9), c: mm(4), loading: 'bending' } });
    expect(code(tall)).toBe('FRC_CRACK_INVALID');
    expect(tall.document).toBe(doc);
    expect(tall.affected).toEqual([]);
    expect(code(execute(doc, 'define_crack', { name: 'b', geometry: { ...SURFACE, loading: 'torsion' } }))).toBe('CMD_INVALID_PARAMS');
    const ok = execute(doc, 'define_crack', { name: 'ok', geometry: { ...SURFACE, a: mm(8), c: mm(4), loading: 'bending' } });
    expect(ok.affected.length).toBe(1);
  });
});

describe('Newman-Raju bending multiplier H (a/c > 1)', () => {
  const x = 0.4;
  const cOverA = 0.5;
  const h1 = 1 - (0.04 + 0.41 * cOverA) * x + (0.55 - 1.93 * 0.5 ** 0.75 + 1.38 * 0.5 ** 1.5) * x ** 2;
  const g1 = -2.11 + 0.77 * cOverA;
  const g2 = 0.55 - 0.72 * 0.5 ** 0.75 + 0.14 * 0.5 ** 1.5;
  const h2 = 1 + g1 * x + g2 * x ** 2;

  it('equals H1 at the surface point and H2 at the deepest point (written-out coefficients, a/c = 2)', () => {
    expect(newmanRajuH(2, x, 0)).toBeCloseTo(h1, 12);
    expect(newmanRajuH(2, x, Math.PI / 2)).toBeCloseTo(h2, 12);
    const p = 0.2 + cOverA + 0.6 * x;
    expect(newmanRajuH(2, x, Math.PI / 6)).toBeCloseTo(h1 + (h2 - h1) * 0.5 ** p, 12);
  });

  it('is 1 for a vanishing crack and symmetric about phi = 90 deg', () => {
    expect(newmanRajuH(1.5, 0, 0.7)).toBeCloseTo(1, 12);
    expect(newmanRajuH(1.5, 0.3, 0.7)).toBeCloseTo(newmanRajuH(1.5, 0.3, Math.PI - 0.7), 12);
  });

  it('a/c > 1 corner g1 uses (c/t)^2 = (c/a)^2 (a/t)^2 and a bare 0.08 (NR 1984): a/c = 2, a/t = 0.4, theta = 0 gives g1 = 1.096', () => {
    const g2AtZero = 1;
    const fTheta = 1;
    const m = Math.sqrt(0.5) * (1.08 - 0.015) + 0.375 * 0.25 * 0.16 - 0.25 * 0.25 * 0.0256;
    expect(newmanRajuCornerF(2, 0.4, 0, 0)).toBeCloseTo(m * 1.096 * g2AtZero * fTheta, 12);
  });

  it('joins the a/c <= 1 branch at a/c = 1 (jump < 1e-8 at every angle and a/t)', () => {
    for (const aOverT of [0, 0.1, 0.3, 0.5, 0.8, 0.95])
      for (let degrees = 0; degrees <= 180; degrees += 15) {
        const phi = (degrees * Math.PI) / 180;
        expect(Math.abs(newmanRajuH(1 + 1e-9, aOverT, phi) - newmanRajuH(1, aOverT, phi))).toBeLessThan(1e-8);
      }
  });

  it('bending K = H x tension K at every front angle for a/c = 2', () => {
    const tall = { ...SURFACE, a: mm(6), c: mm(3) };
    const tension = K(tall)['front'] as Array<{ phiDeg: number; KMPaSqrtM: number }>;
    const bending = K({ ...tall, loading: 'bending' })['front'] as Array<{ phiDeg: number; KMPaSqrtM: number }>;
    bending.forEach((point, index) => {
      const ratio = point.KMPaSqrtM / (tension[index]?.KMPaSqrtM ?? 1);
      expect(relative(ratio, newmanRajuH(2, 0.6, (point.phiDeg * Math.PI) / 180))).toBeLessThan(1e-12);
    });
  });
});

describe('Newman-Raju corner crack (tension)', () => {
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

  it('a/c > 1 branch: written-out M1, M2, M3, g1, g2, f_theta at a/c = 2, a/t = 0.4', () => {
    const cOverA = 0.5;
    const x = 0.4;
    const theta = Math.PI / 3;
    const m = Math.sqrt(cOverA) * (1.08 - 0.03 * cOverA) + 0.375 * cOverA ** 2 * x ** 2 - 0.25 * cOverA ** 2 * x ** 4;
    const g1 = 1 + (0.08 + 0.4 * cOverA ** 2 * x ** 2) * (1 - Math.sin(theta)) ** 3;
    const g2 = 1 + (0.08 + 0.15 * cOverA ** 2 * x ** 2) * (1 - Math.cos(theta)) ** 3;
    const f = (cOverA ** 2 * Math.sin(theta) ** 2 + Math.cos(theta) ** 2) ** 0.25;
    expect(newmanRajuCornerF(2, x, 0, theta)).toBeCloseTo(m * g1 * g2 * f, 12);
  });

  it('joins the a/c <= 1 branch at a/c = 1 (measured jump < 5e-4 relative: the published M2 fit is 0.375385 vs 0.375)', () => {
    for (const aOverT of [0, 0.1, 0.3, 0.5, 0.8, 0.95])
      for (let degrees = 0; degrees <= 90; degrees += 15) {
        const theta = (degrees * Math.PI) / 180;
        const left = newmanRajuCornerF(1, aOverT, 0.1, theta);
        expect(Math.abs(newmanRajuCornerF(1 + 1e-9, aOverT, 0.1, theta) - left) / left).toBeLessThan(5e-4);
      }
  });

  it('a/t -> 0 limit at the depth point (theta = 90 deg, a/c = 2): F = M1 g2 f_theta with g1 = 1, f_theta = sqrt(c/a)', () => {
    const expected = Math.sqrt(0.5) * (1.08 - 0.015) * 1.08 * Math.sqrt(0.5);
    expect(newmanRajuCornerF(2, 0, 0, Math.PI / 2)).toBeCloseTo(expected, 12);
  });

  it('stress_intensity returns a 0..90 degree front and refuses phi > 90, a/c > 2 and c/W >= 0.5', () => {
    const result = K(CORNER);
    const front = result['front'] as Array<{ phiDeg: number }>;
    expect(front.map((point) => point.phiDeg)).toEqual([0, 15, 30, 45, 60, 75, 90]);
    expect(result['validity']).toMatchObject({ inRange: true });
    expect(code(execute(build().doc, 'stress_intensity', { geometry: CORNER, stress: { value: 100, unit: 'MPa' }, phiDeg: 120 }))).toBe(
      'FRC_PARAMS_INVALID',
    );
    const doc = build().doc;
    expect(code(execute(doc, 'define_crack', { name: 'x', geometry: { ...CORNER, a: mm(9), c: mm(4) } }))).toBe('FRC_CRACK_INVALID');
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
    it(`${label} crack grows in a and c until a named stop and stays inside a/c <= 2`, () => {
      const built = build({
        geometry,
        history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
        growth: { aInitial: mm(3), cInitial: mm(6), aDetectable: undefined, aTarget: mm(5) },
      });
      const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
      expect(result['stopReason']).toBe('target');
      expect(result['cFinalM'] as number).toBeGreaterThan(0.006);
      expect((result['aFinalM'] as number) / (result['cFinalM'] as number)).toBeLessThanOrEqual(2 + 1e-9);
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

  it('a corner crack needs cInitial within a/c <= 2 (FRC_K_SOLUTION_OUT_OF_RANGE, no case created)', () => {
    const base = build({ geometry: CORNER, growth: { aInitial: mm(3), cInitial: mm(6) } });
    const refused = execute(base.doc, 'create_crack_growth_case', {
      name: 'bad',
      crackId: base.crackId,
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: base.historyId, scale: 1 }],
      growth: { aInitial: mm(7.5), cInitial: mm(3) },
    });
    expect(code(refused)).toBe('FRC_K_SOLUTION_OUT_OF_RANGE');
    expect(refused.document).toBe(base.doc);
  });
});

describe('two-DOF growth across a/c = 1', () => {
  for (const [label, geometry, start] of [
    ['surface tension', SURFACE, { a: 4.8, c: 4 }],
    ['surface bending', { ...SURFACE, loading: 'bending' }, { a: 4.8, c: 4 }],
    ['corner', CORNER, { a: 4.2, c: 4 }],
  ] as const) {
    it(`${label}: a front that starts above a/c = 1 crosses a/c = 1 with a smooth (step-free) a/c history`, () => {
      const built = build({
        geometry: { ...geometry, t: mm(20) },
        history: { data: { form: 'blocks', rows: [{ max: 100, min: 0, cycles: 1 }] } },
        growth: { aInitial: mm(start.a), cInitial: mm(start.c), aDetectable: undefined, aTarget: mm(8) },
      });
      const result = data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
      const curve = result['curve'] as Array<{ aM: number; cM: number }>;
      const ratios = curve.map((point) => point.aM / point.cM);
      expect(ratios[0]).toBeCloseTo(start.a / start.c, 12);
      expect(ratios.some((ratio) => ratio < 1)).toBe(true);
      const steps = ratios.slice(1).map((ratio, index) => Math.abs(ratio - (ratios[index] ?? ratio)));
      expect(Math.max(...steps)).toBeLessThan(0.1);
      expect(result['stopReason']).toBe('target');
    });
  }
});
