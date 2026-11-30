import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { plasticZoneSize, wheelerFactor } from '@cae/fracture/retardation';
import { build, code, data, materialDoc, mm, relative, type Built } from './support';

const metre = (value: number): { value: number; unit: string } => ({ value, unit: 'm' });
const WHEELER = { kind: 'wheeler', exponent: 2, source: 'unit test (analytic check)', plasticZone: 'plane_stress' } as const;
const C = 1e-11;
const M = 3;
const SIGMA_Y = 300;

/** Single overload (0-200 MPa, 1 cycle) then 0-100 MPa for ever; huge plate so beta = 1 (to 1e-7). */
const overloadCase = (extra: Record<string, unknown> = {}, aTargetM = 0.008): Built =>
  build({
    geometry: { a: mm(5), W: metre(100) },
    history: {
      data: {
        form: 'blocks',
        rows: [
          { max: 200, min: 0, cycles: 1 },
          { max: 100, min: 0, cycles: 1e12 },
        ],
      },
    },
    growth: { aInitial: mm(5), aTarget: mm(aTargetM * 1000) },
    extra: { integration: { maxDaOverA: 0.001 }, ...extra },
  });

const lifeOf = (built: { doc: Parameters<typeof execute>[0]; caseId: string }): Record<string, unknown> =>
  data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId, samples: 20 }));

/** Reference N for 1 overload then baseline growth: Wheeler zone integral by Simpson on a (independent of the integrator). */
function referenceLife(aTarget: number): number {
  const rate = (a: number, s: number): number => C * (s * Math.sqrt(Math.PI * a)) ** M;
  const a0 = 0.005;
  const a1 = a0 + rate(a0, 200);
  const envelope = a1 + a1 * (200 / SIGMA_Y) ** 2;
  const aEnd = envelope / (1 + (100 / SIGMA_Y) ** 2);
  const integrand = (a: number): number => {
    const zone = a * (100 / SIGMA_Y) ** 2;
    const cp = a + zone < envelope ? (zone / (envelope - a)) ** WHEELER.exponent : 1;
    return 1 / (cp * rate(a, 100));
  };
  const simpson = (lo: number, hi: number): number => {
    const n = 20000;
    const h = (hi - lo) / n;
    let sum = integrand(lo) + integrand(hi);
    for (let i = 1; i < n; i += 1) sum += integrand(lo + i * h) * (i % 2 === 1 ? 4 : 2);
    return (sum * h) / 3;
  };
  return 1 + simpson(a1, Math.min(aEnd, aTarget)) + (aTarget > aEnd ? simpson(aEnd, aTarget) : 0);
}

describe('Wheeler retardation: formulas', () => {
  it('plastic zone r_p = K^2 / (alpha pi sigma_y^2); Wheeler factor (r_i / distance)^m inside the zone, 1 outside', () => {
    expect(plasticZoneSize(30, 300, 1)).toBeCloseTo(1 / Math.PI / 100, 14);
    expect(plasticZoneSize(30, 300, 3)).toBeCloseTo(1 / Math.PI / 300, 14);
    expect(wheelerFactor(1, 4, 2)).toBeCloseTo(1 / 16, 14);
    expect(wheelerFactor(1, 1, 2)).toBe(1);
    expect(wheelerFactor(2, 1, 2)).toBe(1);
  });
});

describe('Wheeler retardation: growth', () => {
  it('a single overload delays growth by the analytic Wheeler integral over the overload zone (0.3 %)', () => {
    const retarded = lifeOf(overloadCase({ retardation: WHEELER }));
    const free = lifeOf(overloadCase());
    expect(retarded['stopReason']).toBe('target');
    expect(retarded['retardation']).toMatchObject({ kind: 'wheeler', exponent: 2, alpha: 1 });
    expect(relative(retarded['lifeCycles'] as number, referenceLife(0.008))).toBeLessThan(0.003);
    expect((retarded['lifeCycles'] as number) / (free['lifeCycles'] as number)).toBeGreaterThan(1.5);
  });

  it('right after the overload the rate is Cp times the constant-amplitude rate with Cp = (r_i / r_ol)^m = (S_i / S_ol)^(2m) = 1/16', () => {
    const a1 = 0.005 + C * (200 * Math.sqrt(Math.PI * 0.005)) ** M;
    const target = a1 + 2e-6;
    const retarded = lifeOf(overloadCase({ retardation: WHEELER }, target));
    const cycles = (retarded['lifeCycles'] as number) - 1;
    const baseline = C * (100 * Math.sqrt(Math.PI * a1)) ** M;
    const cp = 2e-6 / (cycles * baseline);
    expect(relative(cp, 1 / 16)).toBeLessThan(0.02);
  });

  it('plane strain (alpha 3) has a smaller zone and so a shorter delay', () => {
    const strain = lifeOf(overloadCase({ retardation: { ...WHEELER, plasticZone: 'plane_strain' } }));
    const stress = lifeOf(overloadCase({ retardation: WHEELER }));
    expect(strain['lifeCycles'] as number).toBeLessThan(stress['lifeCycles'] as number);
    expect(strain['lifeCycles'] as number).toBeGreaterThan(lifeOf(overloadCase())['lifeCycles'] as number);
  });

  it('constant amplitude is not retarded: the Wheeler path agrees with the block integral; without retardation the result is unchanged', () => {
    const plain = build({ extra: { integration: { maxDaOverA: 0.001 } } });
    const wheeler = build({ extra: { integration: { maxDaOverA: 0.001 }, retardation: WHEELER } });
    const none = data(execute(plain.doc, 'compute_crack_growth', { caseId: plain.caseId }));
    const withWheeler = data(execute(wheeler.doc, 'compute_crack_growth', { caseId: wheeler.caseId }));
    expect(none['retardation']).toBe('none');
    expect(relative(withWheeler['lifeCycles'] as number, none['lifeCycles'] as number)).toBeLessThan(2e-3);
    expect(withWheeler['stopReason']).toBe(none['stopReason']);
  });

  it('a repeating block spectrum (overload every block) settles into a retarded steady state and still terminates', () => {
    const periodic = build({
      history: {
        data: {
          form: 'blocks',
          rows: [
            { max: 200, min: 0, cycles: 1 },
            { max: 100, min: 0, cycles: 500 },
          ],
        },
      },
    });
    const withRetardation = build({
      history: {
        data: {
          form: 'blocks',
          rows: [
            { max: 200, min: 0, cycles: 1 },
            { max: 100, min: 0, cycles: 500 },
          ],
        },
      },
      extra: { retardation: WHEELER },
    });
    const free = data(execute(periodic.doc, 'compute_crack_growth', { caseId: periodic.caseId }));
    const slow = data(execute(withRetardation.doc, 'compute_crack_growth', { caseId: withRetardation.caseId }));
    expect(slow['lifeCycles'] as number).toBeGreaterThan(free['lifeCycles'] as number);
    expect(slow['stopReason']).toBe(free['stopReason']);
  });
});

describe('Wheeler retardation: stops', () => {
  const withModel = (model: Record<string, unknown>): Record<string, unknown> => {
    const added = execute(materialDoc(), 'add_material_model', {
      material: 'dt_test',
      id: 'm2',
      model: { ...model, units: 'm/cycle|MPa*m^0.5', conditions: {} },
      basis: 'company',
      source: { citation: 'test' },
    });
    const built = build({ doc: added.document, growthModelId: 'm2', extra: { retardation: WHEELER } });
    return data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }));
  };
  it('runs out at 1e8 cycles for a very slow law, is arrested below the threshold, and reports fracture for a fast one', () => {
    expect(withModel({ kind: 'da_dn_paris', C: 1e-17, m: 3 })).toMatchObject({ stopReason: 'runout', lifeCycles: 1e8 });
    expect(withModel({ kind: 'da_dn_paris', C: 1e-16, m: 3, dKth: 100 })).toMatchObject({
      stopReason: 'arrest',
      lifeCycles: Number.POSITIVE_INFINITY,
    });
    expect(withModel({ kind: 'da_dn_paris', C: 1e-11, m: 3 })['stopReason']).toBe('fracture');
  });
  it('a target at the start has life 0', () => {
    const built = build({ growth: { aTarget: mm(5) }, extra: { retardation: WHEELER } });
    expect(data(execute(built.doc, 'compute_crack_growth', { caseId: built.caseId }))).toMatchObject({
      stopReason: 'target',
      lifeCycles: 0,
    });
  });
});

describe('Wheeler retardation: refusals (no invented defaults)', () => {
  const refuse = (
    retardation: Record<string, unknown>,
    history: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ): string | undefined => {
    const base = build();
    const result = execute(base.doc, 'create_crack_growth_case', {
      name: 'r',
      crackId: base.crackId,
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: base.historyId, scale: 1 }],
      growth: { aInitial: mm(5) },
      retardation,
      ...history,
      ...extra,
    });
    expect(result.document).toBe(base.doc);
    return code(result);
  };
  it.each([
    ['blank source', { ...WHEELER, source: '  ' }, {}],
    ['exponent 0', { ...WHEELER, exponent: 0 }, {}],
    ['rainflow sequence', WHEELER, { sequence: 'rainflow_blocks' }],
  ])('%s -> FRC_RETARDATION_INVALID, unchanged document', (_label, retardation, extra) => {
    expect(refuse(retardation, {}, extra)).toBe('FRC_RETARDATION_INVALID');
  });
  it('a missing exponent or plastic-zone choice is rejected by the schema (no default)', () => {
    expect(refuse({ kind: 'wheeler', source: 'x', plasticZone: 'plane_stress' })).toBe('CMD_INVALID_PARAMS');
  });
  it('without Fty on the record the plastic zone cannot be sized', () => {
    const built = build();
    const record = built.doc.materials['dt_test'];
    const stripped = { ...built.doc, materials: { ...built.doc.materials, dt_test: { ...record, propertyModels: [] } } };
    const result = execute(stripped as unknown as typeof built.doc, 'create_crack_growth_case', {
      name: 'r',
      crackId: built.crackId,
      material: { recordId: 'dt_test', growthModelId: 'paris1', toughnessModelId: 'kc1' },
      histories: [{ historyId: built.historyId, scale: 1 }],
      growth: { aInitial: mm(5) },
      retardation: WHEELER,
    });
    expect(code(result)).toBe('FRC_RETARDATION_INVALID');
  });
});
