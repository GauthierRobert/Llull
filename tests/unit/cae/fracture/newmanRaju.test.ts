import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { newmanRajuF, newmanRajuQ, solvedGeometry, surfaceRangeProblem, validityOf, betaOf } from '@cae/fracture/kSolutions';
import { code, data, materialDoc, mm, relative } from './support';

/** Complete elliptic integral of the second kind E(k) by Simpson on [0, pi/2] (independent of the module under test). */
function ellipticE(k2: number): number {
  const n = 2000;
  const h = Math.PI / 2 / n;
  const f = (x: number): number => Math.sqrt(1 - k2 * Math.sin(x) ** 2);
  let sum = f(0) + f(Math.PI / 2);
  for (let i = 1; i < n; i += 1) sum += f(i * h) * (i % 2 === 1 ? 4 : 2);
  return (sum * h) / 3;
}

describe('Newman-Raju surface crack (tension)', () => {
  it('Q matches the exact ellipse integral E(k)^2 within the 0.13 % of the fit, both aspect branches', () => {
    for (const aOverC of [0.2, 0.4, 0.5, 0.8, 1, 1.25, 1.5, 2]) {
      const k2 = aOverC <= 1 ? 1 - aOverC ** 2 : 1 - 1 / aOverC ** 2;
      expect(relative(newmanRajuQ(aOverC), ellipticE(k2) ** 2)).toBeLessThan(0.0015);
    }
    expect(newmanRajuQ(1)).toBeCloseTo(2.464, 12);
  });

  it('the a/c <= 1 and a/c > 1 branches of F join at a/c = 1 (all phi, a/t) within 0.5 %', () => {
    for (const aOverT of [0.1, 0.5, 0.8])
      for (const phiDeg of [0, 30, 60, 90, 120, 180]) {
        const phi = (phiDeg * Math.PI) / 180;
        const below = newmanRajuF(1 - 1e-9, aOverT, 0.1, phi);
        const above = newmanRajuF(1 + 1e-9, aOverT, 0.1, phi);
        expect(relative(above, below)).toBeLessThan(0.005);
      }
  });

  it('limits: semicircular crack at a/t -> 0 has F = 1.04 at every phi but g(0) = 1.1 at the surface; a/c = 2 F = M1 f_phi', () => {
    expect(newmanRajuF(1, 0, 0, Math.PI / 2)).toBeCloseTo(1.04, 12);
    expect(newmanRajuF(1, 0, 0, 0)).toBeCloseTo(1.04 * 1.1, 12);
    expect(newmanRajuF(2, 0, 0, Math.PI / 2)).toBeCloseTo(0.5 * 1.02, 12);
    expect(newmanRajuF(2, 0, 0, 0)).toBeCloseTo(Math.sqrt(0.5) * 1.02 * 1.1, 12);
    expect(betaOf({ kind: 'surface_semi_elliptical', a: 0.001, c: 0.001, t: 1, b: 10 })).toBeCloseTo(1.04 / Math.sqrt(2.464), 3);
  });

  it('finite-width factor grows with c/b and is symmetric in phi about the plate plane only through phi in [0, 180]', () => {
    expect(newmanRajuF(0.5, 0.5, 0.3, Math.PI / 2)).toBeGreaterThan(newmanRajuF(0.5, 0.5, 0.05, Math.PI / 2));
  });

  it('range: named problem text per violated limit, valid inside', () => {
    expect(surfaceRangeProblem(0.002, 0.004, 0.01, 0.05)).toBeNull();
    expect(surfaceRangeProblem(0.002, 0.04, 0.01, 0.5)).toMatch(/a\/c = 0.05000 must be in \[0.2, 2\]/);
    expect(surfaceRangeProblem(0.002, 0.0005, 0.01, 0.5)).toMatch(/a\/c = 4.000/);
    expect(surfaceRangeProblem(0.002, 0.03, 0.01, 0.05)).toMatch(/c\/b = 0.6000 must be < 0.5/);
    expect(surfaceRangeProblem(0.01, 0.01, 0.01, 0.5)).toMatch(/a\/t = 1.000 must be < 1/);
    expect(solvedGeometry({ kind: 'surface_semi_elliptical', a: mm(3), c: mm(2), t: mm(10), b: mm(50) })).toMatchObject({ a: 0.003 });
    expect(validityOf({ kind: 'surface_semi_elliptical', a: 0.003, c: 0.002, t: 0.01, b: 0.05 }).inRange).toBe(true);
    expect(validityOf({ kind: 'surface_semi_elliptical', a: 0.003, c: 0.0005, t: 0.01, b: 0.05 }).inRange).toBe(false);
  });

  it('stress_intensity: K along the front every 15 deg, deepest = phi 90; refuses phi outside [0, 180] and out-of-range shapes', () => {
    const geometry = { kind: 'surface_semi_elliptical', a: mm(4), c: mm(3), t: mm(10), b: mm(50) };
    const result = data(execute(createEmptyDocument(), 'stress_intensity', { geometry, stress: { value: 100, unit: 'MPa' } }));
    const front = result['front'] as Array<{ phiDeg: number; KMPaSqrtM: number }>;
    expect(front).toHaveLength(13);
    expect(front[6]?.phiDeg).toBe(90);
    expect(front[6]?.KMPaSqrtM).toBeCloseTo(result['KMPaSqrtM'] as number, 10);
    const a = 0.004;
    const expectedDeep = (newmanRajuF(4 / 3, 0.4, 0.06, Math.PI / 2) / Math.sqrt(newmanRajuQ(4 / 3))) * 100 * Math.sqrt(Math.PI * a);
    expect(relative(result['KMPaSqrtM'] as number, expectedDeep)).toBeLessThan(1e-12);
    const deep = data(
      execute(createEmptyDocument(), 'stress_intensity', {
        geometry: { ...geometry, a: mm(9), c: mm(10) },
        stress: { value: 100, unit: 'MPa' },
      }),
    );
    expect((deep['items'] as Array<{ code: string }>).map((entry) => entry.code)).toContain('FRC_K_SOLUTION_ACCURACY');
    const doc = createEmptyDocument();
    const bad = execute(doc, 'stress_intensity', { geometry, stress: { value: 100, unit: 'MPa' }, phiDeg: 200 });
    expect(code(bad)).toBe('FRC_PARAMS_INVALID');
    expect(bad.document).toBe(doc);
    const outOfRange = execute(doc, 'stress_intensity', { geometry: { ...geometry, c: mm(1) }, stress: { value: 100, unit: 'MPa' } });
    expect(code(outOfRange)).toBe('FRC_CRACK_INVALID');
    expect(outOfRange.summary).toMatch(/a\/c = 4.000 must be in \[0.2, 2\]/);
    const straight = data(
      execute(doc, 'stress_intensity', {
        geometry: { kind: 'center_through', a: mm(5), W: mm(100), t: mm(2) },
        stress: { value: 50, unit: 'MPa' },
      }),
    );
    expect(straight['front']).toBeNull();
    expect(materialDoc()).toBeDefined();
  });
});
