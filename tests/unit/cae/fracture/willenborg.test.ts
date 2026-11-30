import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { build, code, data, mm, relative, type Built } from './support';

const metre = (value: number): { value: number; unit: string } => ({ value, unit: 'm' });
const WILLENBORG = { kind: 'willenborg', source: 'unit test (analytic check)', plasticZone: 'plane_stress' } as const;
const C = 1e-11;
const M = 3;
const SIGMA_Y = 300;

/** One overload (0-`overload` MPa) then 0-100 MPa cycles; huge plate so beta = 1. */
const overloadCase = (overload: number, extra: Record<string, unknown> = {}, aTargetM = 0.008): Built =>
  build({
    geometry: { a: mm(5), W: metre(100) },
    history: {
      data: {
        form: 'blocks',
        rows: [
          { max: overload, min: 0, cycles: 1 },
          { max: 100, min: 0, cycles: 1e12 },
        ],
      },
    },
    growth: { aInitial: mm(5), aTarget: mm(aTargetM * 1000) },
    extra: { integration: { maxDaOverA: 0.001 }, ...extra },
  });

const lifeOf = (built: Built): Record<string, unknown> =>
  data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId, samples: 20 }));

/** Independent Simpson integral of dN = da / (C Kmax,eff^3) with Kmax,eff = 2 Kmax - K_ol sqrt((envelope - a) / Z_ol) (R = 0, plain Willenborg). */
function referenceLife(overload: number, aTarget: number): number {
  const kOf = (a: number, s: number): number => s * Math.sqrt(Math.PI * a);
  const a0 = 0.005;
  const a1 = a0 + C * kOf(a0, overload) ** M;
  const zone = a1 * (overload / SIGMA_Y) ** 2;
  const envelope = a1 + zone;
  const aEnd = envelope / (1 + (100 / SIGMA_Y) ** 2);
  const integrand = (a: number): number => {
    const own = a * (100 / SIGMA_Y) ** 2;
    const keff = a + own < envelope ? 2 * kOf(a, 100) - kOf(a1, overload) * Math.sqrt((envelope - a) / zone) : kOf(a, 100);
    return 1 / (C * keff ** M);
  };
  const simpson = (lo: number, hi: number): number => {
    const n = 40000;
    const h = (hi - lo) / n;
    let sum = integrand(lo) + integrand(hi);
    for (let i = 1; i < n; i += 1) sum += integrand(lo + i * h) * (i % 2 === 1 ? 4 : 2);
    return (sum * h) / 3;
  };
  return 1 + simpson(a1, Math.min(aEnd, aTarget)) + (aTarget > aEnd ? simpson(aEnd, aTarget) : 0);
}

describe('Willenborg retardation', () => {
  it('a 1.6x overload delays growth by the analytic effective-K integral (0.5 %)', () => {
    const retarded = lifeOf(overloadCase(160, { retardation: WILLENBORG }));
    const free = lifeOf(overloadCase(160));
    expect(retarded['stopReason']).toBe('target');
    expect(retarded['retardation']).toMatchObject({ kind: 'willenborg', alpha: 1, shutOffRatio: null });
    expect(relative(retarded['lifeCycles'] as number, referenceLife(160, 0.008))).toBeLessThan(0.005);
    expect((retarded['lifeCycles'] as number) / (free['lifeCycles'] as number)).toBeGreaterThan(1.5);
  });

  it('a 2x overload reaches the plain-Willenborg shut-off ratio: growth stops (runout at 1e8 cycles, a stays at the overload size)', () => {
    const result = lifeOf(overloadCase(200, { retardation: WILLENBORG }));
    expect(result['stopReason']).toBe('runout');
    expect(result['aFinalM'] as number).toBeLessThan(0.00501);
  });

  it('generalized Willenborg: shutOffRatio 1.6 stops growth at a 1.6x overload; 2 equals plain; a larger ratio retards less', () => {
    const at = (ratio: number, overload: number): Record<string, unknown> =>
      lifeOf(overloadCase(overload, { retardation: { ...WILLENBORG, shutOffRatio: ratio } }));
    expect(at(1.6, 160)['stopReason']).toBe('runout');
    expect(at(1.6, 160)['aFinalM'] as number).toBeLessThan(0.00501);
    const plain = lifeOf(overloadCase(160, { retardation: WILLENBORG }))['lifeCycles'] as number;
    expect(relative(at(2, 160)['lifeCycles'] as number, plain)).toBeLessThan(1e-9);
    const loose = at(4, 160)['lifeCycles'] as number;
    expect(loose).toBeLessThan(plain);
    expect(loose).toBeGreaterThan(lifeOf(overloadCase(160))['lifeCycles'] as number);
  });

  it('constant amplitude is not retarded and a retarded block spectrum terminates', () => {
    const plain = build({ extra: { integration: { maxDaOverA: 0.001 } } });
    const will = build({ extra: { integration: { maxDaOverA: 0.001 }, retardation: WILLENBORG } });
    const a = data(execute(plain.doc, 'compute_crack_growth', { caseId: plain.caseId }));
    const b = data(execute(will.doc, 'compute_crack_growth', { caseId: will.caseId }));
    expect(relative(b['lifeCycles'] as number, a['lifeCycles'] as number)).toBeLessThan(2e-3);
    const rows = [
      { max: 150, min: 0, cycles: 1 },
      { max: 100, min: 0, cycles: 500 },
    ];
    const periodic = build({ history: { data: { form: 'blocks', rows } }, extra: { retardation: WILLENBORG } });
    const result = data(execute(periodic.doc, 'compute_crack_growth', { caseId: periodic.caseId }));
    expect(Number.isFinite(result['lifeCycles'] as number)).toBe(true);
  });

  it('refuses a blank source, shutOffRatio <= 1, rainflow_blocks and surface cracks (FRC_RETARDATION_INVALID)', () => {
    const base = build();
    const create = (extra: Record<string, unknown>): ReturnType<typeof execute> =>
      execute(base.doc, 'create_crack_growth_case', {
        name: 'x',
        crackId: base.crackId,
        material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
        histories: [{ historyId: base.historyId, scale: 1 }],
        growth: { aInitial: mm(5) },
        ...extra,
      });
    for (const extra of [
      { retardation: { ...WILLENBORG, source: ' ' } },
      { retardation: { ...WILLENBORG, shutOffRatio: 1 } },
      { retardation: WILLENBORG, sequence: 'rainflow_blocks' },
    ]) {
      const result = create(extra);
      expect(code(result)).toBe('FRC_RETARDATION_INVALID');
      expect(result.document).toBe(base.doc);
    }
    const surface = execute(base.doc, 'define_crack', {
      name: 's',
      geometry: { kind: 'surface_semi_elliptical', a: mm(2), c: mm(4), t: mm(10), b: mm(50) },
    });
    const refused = execute(surface.document, 'create_crack_growth_case', {
      name: 'x',
      crackId: surface.affected[0],
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: base.historyId, scale: 1 }],
      growth: { aInitial: mm(2), cInitial: mm(4) },
      retardation: WILLENBORG,
    });
    expect(code(refused)).toBe('FRC_RETARDATION_INVALID');
  });
});
