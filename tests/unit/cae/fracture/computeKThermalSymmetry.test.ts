import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { code, data, relative } from './support';
import { feK, type FeKOptions } from './feKFixtures';
import { interactionIntegral, isIntegralFailure } from '@cae/fracture/interactionIntegral';
import type { AlphaSeries, PlaneThermal } from '@cae/fracture/thermalExpansion';
import { seamedGrid } from './ringFixtures';
import { thermalStrainOf } from '@cae/fracture/thermalStrain';
import { symmetryRefusal } from '@cae/fracture/symmetry';
import type { FeMeshArtifact } from '@core/model/analysis';

const PLANE_STRESS = { state: 'plane_stress', nu: 0.3 } as const;

const tip = { x: 0, y: 0 };
const CONSTANT: AlphaSeries = { kelvin: [], alpha: [12e-6] };

function compute(options: FeKOptions, params: Record<string, unknown> = {}): ReturnType<typeof execute> {
  const fixture = feK(options);
  return execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx);
}
const K_REF = 50 * Math.sqrt(Math.PI * 0.001);
const KI = (result: ReturnType<typeof execute>): number => data(result)['KIMPaSqrtM'] as number;

describe('compute_k_from_fe with thermal strain (Shih, Moran, Nakamura 1986 domain term)', () => {
  it('a uniformly heated stress-free cracked plate has K = 0 (free expansion)', () => {
    const result = compute({ thermal: 'uniform', freeExpansion: true, mechanical: false });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(1e-6);
    expect(data(result)['thermal']).toMatchObject({ alphaPerK: 12e-6, minK: 393.15, maxK: 393.15 });
    expect(result.summary).toContain('thermal strain alpha');
  });

  it('a linear temperature gradient with free (compatible) expansion is stress-free: K = 0, and K_II = 0', () => {
    const result = compute({ thermal: 'expression', freeExpansion: true, mechanical: false });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(5e-4);
    expect(Math.abs(data(result)['KIIMPaSqrtM'] as number) / K_REF).toBeLessThan(5e-4);
  });

  it('the gradient fixture exercises the term: without it K_I is ~3e3 x larger, with it the residual converges as h^1.5', () => {
    const [alphaG, material] = [12e-6 * 100, { E: 210000, nu: 0.3, state: 'plane_stress' as const }];
    const residual = (cells: number): { without: number; withTerm: number } => {
      const model = seamedGrid({
        type: 'CPS8',
        cells,
        half: 0.5,
        displacement: (x, y) => [alphaG * ((x * x) / 2 - (y * y) / 2), alphaG * x * y],
      });
      const temperature = new Map([...model.coords].map(([id, [x]]) => [id, 293.15 + 100 * x] as const));
      const thermal: PlaneThermal = { temperature, referenceK: 293.15, axisAngle: 0, axes: [CONSTANT, CONSTANT] };
      const setup = { tip: [0, 0] as const, angle: 0, material };
      const [without, withTerm] = [interactionIntegral(model, setup, 4), interactionIntegral({ ...model, thermal }, setup, 4)];
      if (isIntegralFailure(without) || isIntegralFailure(withTerm)) throw new Error('integral failed');
      return { without: Math.abs(without[1]?.KI ?? 0), withTerm: Math.abs(withTerm[1]?.KI ?? Number.NaN) };
    };
    const [coarse, fine] = [residual(10), residual(20)];
    expect(coarse.withTerm).toBeLessThan(1e-3 * coarse.without);
    expect(fine.withTerm).toBeLessThan(0.4 * coarse.withTerm);
  });

  it.each(['uniform', 'expression'] as const)(
    'mechanical Westergaard field + free %s thermal expansion: K equals the mechanical K',
    (thermal) => {
      const result = compute({ thermal, freeExpansion: true });
      const mechanical = compute({});
      expect(relative(KI(result), KI(mechanical))).toBeLessThan(5e-4);
      expect(relative(KI(result), K_REF)).toBeLessThan(0.005);
    },
  );

  it('a thermal field whose strain is NOT in the displacement (the plate is restrained) gives a different K than the mechanical one', () => {
    const restrained = compute({ thermal: 'expression' }, { maxSpreadPct: 1e30 });
    expect(code(restrained)).toBeUndefined();
    expect(relative(KI(restrained), K_REF)).toBeGreaterThan(1e-3);
  });

  it('flags an unverified CTE model as an item, and refuses a CTE outside its validity range', () => {
    const flagged = compute({ thermal: 'uniform', freeExpansion: true, mechanical: false, cteUnverified: true });
    expect(code(flagged)).toBeUndefined();
    expect(data(flagged)).toMatchObject({ unverified: true });
    expect((data(flagged)['items'] as { code: string }[]).map((entry) => entry.code)).toEqual(['FRC_THERMAL_CTE_UNVERIFIED']);
    const range = compute({ thermal: 'uniform', freeExpansion: true, cteValidityK: [273, 300] });
    expect(code(range)).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(range.summary).toContain('unusable');
  });

  it('refuses an invalid reference temperature unit and a material without property models as no-thermal', () => {
    const fixture = feK({ thermal: 'uniform' });
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    const setup = analysis?.thermomech;
    if (analysis === undefined || setup === undefined) throw new Error('fixture');
    const mesh = { unitSystem: 'N-mm-t-s', nodes: [[1, 0, 0, 0]] } as unknown as FeMeshArtifact;
    const bad = { ...analysis, thermomech: { ...setup, referenceTemperature: { value: 1, unit: 'kg' } } };
    expect(thermalStrainOf(fixture.doc, bad, mesh, 'steel', null, PLANE_STRESS)).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(thermalStrainOf(fixture.doc, analysis, mesh, 'nobody', null, PLANE_STRESS)).toBeNull();
  });

  it('refuses a field that cannot be resolved at the mesh nodes, naming the cause', () => {
    const fixture = feK({ thermal: 'expression' });
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    const setup = analysis?.thermomech;
    if (analysis === undefined || setup === undefined) throw new Error('fixture');
    const broken = {
      ...analysis,
      thermomech: {
        ...setup,
        field: { kind: 'expression' as const, expression: '1 / (x - x)', coordinatesUnit: 'mm' as const, temperatureUnit: 'degC' as const },
      },
    };
    const mesh = { unitSystem: 'N-mm-t-s', nodes: [[1, 0, 0, 0]] } as unknown as FeMeshArtifact;
    const doc = { ...fixture.doc, analysis: { ...fixture.doc.analysis, cases: { [fixture.analysisId]: broken } } } as typeof fixture.doc;
    const result = thermalStrainOf(doc, broken, mesh, 'steel', null, PLANE_STRESS);
    expect(result).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(result)).toContain('cannot be evaluated');
  });
});

describe('compute_k_from_fe on a symmetric half-model (mode I)', () => {
  const half = { grid: { upperOnly: true } } as const;

  it.each(['symmetry', 'roller'] as const)(
    'K_I of the half Westergaard mesh with a %s support on the edge equals the full-model K_I',
    (edgeSupport) => {
      const result = compute({ ...half, edgeSupport });
      expect(code(result)).toBeUndefined();
      expect(relative(KI(result), KI(compute({})))).toBeLessThan(1e-9);
      expect(relative(KI(result), K_REF)).toBeLessThan(0.005);
      expect(data(result)).toMatchObject({ halfModel: true, KIIMPaSqrtM: 0, unverified: false });
      expect(result.summary).toContain('symmetric half-model');
    },
  );

  it('a half-model rotated by 90 degrees (crack along +y) with a symmetry or roller support gives the same K_I', () => {
    for (const edgeSupport of ['symmetry', 'roller'] as const) {
      const result = compute({ grid: { upperOnly: true, angle: Math.PI / 2 }, edgeSupport }, { crackAngleDeg: 90 });
      expect(code(result), edgeSupport).toBeUndefined();
      expect(relative(KI(result), K_REF)).toBeLessThan(0.005);
    }
  });

  it('a full model reports halfModel false', () => {
    expect(data(compute({}))).toMatchObject({ halfModel: false });
  });

  it.each(['fixed', 'pinned', 'roller_wrong_dof', 'none'] as const)(
    'refuses the half-model edge supported as %s: not a symmetry condition',
    (edgeSupport) => {
      const result = compute({ ...half, edgeSupport });
      expect(code(result)).toBe('FRC_SYMMETRY_UNSUPPORTED');
      expect(result.summary).toContain('not a symmetry condition');
    },
  );

  it('names the support that acts on the edge instead of a symmetry condition', () => {
    expect(compute({ ...half, edgeSupport: 'fixed' }).summary).toContain("fixed support 'edge'");
    expect(compute({ ...half, edgeSupport: 'none' }).summary).toContain('no support acts there');
  });

  it('records the half-model as an info item (K_II = 0 by symmetry), not as unverified', () => {
    const out = data(compute({ ...half, edgeSupport: 'symmetry' }));
    expect((out['items'] as { code: string; severity: string }[]).map((entry) => [entry.code, entry.severity])).toEqual([
      ['FRC_HALF_MODEL_MODE_I', 'info'],
    ]);
    expect(compute({}, { mixedMode: true }).summary).toContain('rejected');
  });

  it('half-model with a free-expansion thermal field: K_I equals the mechanical K_I', () => {
    const result = compute({ ...half, edgeSupport: 'symmetry', thermal: 'uniform', freeExpansion: true });
    expect(relative(KI(result), K_REF)).toBeLessThan(0.005);
  });

  it('refuses a non-axis-aligned crack line (no symmetry support can be stated)', () => {
    const fixture = feK({ ...half, edgeSupport: 'symmetry' });
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    const mesh = { nodeSets: {} } as unknown as FeMeshArtifact;
    const ring = { ring: 1, innerRadius: 1, outerRadius: 3, KI: 0, KII: 0, J: 0, elements: 1, half: true, symmetryNodes: [1], scale: 1 };
    if (analysis === undefined) throw new Error('fixture');
    const model = { coords: new Map([[1, [1, 0] as const]]), displacement: new Map(), elements: [] };
    const refused = symmetryRefusal(analysis, mesh, model, { tip: [0, 0], angle: Math.PI / 6 }, [ring]);
    expect(refused).toMatchObject({ code: 'FRC_SYMMETRY_UNSUPPORTED' });
    expect(refused?.message).toContain('not axis-aligned');
    expect(symmetryRefusal(analysis, mesh, model, { tip: [0, 0], angle: 0 }, [{ ...ring, half: false, symmetryNodes: [] }])).toBeNull();
  });
});

describe('thermal strain state and spread floor', () => {
  it('refuses a plane-strain thermal model without its out-of-plane CTE', () => {
    const material = { E: 1, nu: 0.3, state: 'plane_strain' as const };
    const model = seamedGrid({ type: 'CPS4', cells: 4, half: 1, displacement: () => [0, 0] });
    const result = interactionIntegral(
      { ...model, thermal: { temperature: new Map(), referenceK: 293, axisAngle: 0, axes: [CONSTANT, CONSTANT] } },
      { tip: [0, 0], angle: 0, material },
      3,
    );
    expect(isIntegralFailure(result) && result.code).toBe('FRC_THERMAL_IN_DOMAIN');
  });

  it('still refuses a real ring spread at the default 5 %, K ~ 0 or not', () => {
    expect(code(compute({}, { maxSpreadPct: 1e-9 }))).toBe('FRC_CONTOUR_SPREAD');
  });
});

describe('symmetry supports', () => {
  const fixture = feK({ grid: { upperOnly: true }, edgeSupport: 'symmetry' });
  const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
  const ring = { ring: 1, innerRadius: 1, outerRadius: 3, KI: 0, KII: 0, J: 0, elements: 1, half: true, symmetryNodes: [1, 2], scale: 1 };
  const model = {
    coords: new Map([
      [1, [1, 0] as const],
      [2, [2, 0.5] as const],
    ]),
    displacement: new Map(),
    elements: [],
  };
  const line = { tip: [0, 0] as const, angle: 0 };
  const constraint = (kind: 'symmetry' | 'displacement', dofs?: Record<string, number>): NonNullable<typeof analysis> => {
    if (analysis === undefined) throw new Error('fixture');
    return {
      ...analysis,
      constraints: { c1: { id: 'c1', name: 'edge', kind, ...(dofs === undefined ? {} : { dofs }), target: { entityId: 'e' } } },
    } as unknown as NonNullable<typeof analysis>;
  };
  const mesh = { nodeSets: { C_c1: [1, 2, 99] } } as unknown as FeMeshArtifact;

  it('a symmetry support with a node off the crack line is not a symmetry condition on it; one on the line is', () => {
    expect(symmetryRefusal(constraint('symmetry'), mesh, model, line, [ring])?.message).toContain('node(s) 1, 2');
    const onLine = {
      ...model,
      coords: new Map([
        [1, [1, 0] as const],
        [2, [2, 0] as const],
      ]),
    };
    expect(symmetryRefusal(constraint('symmetry'), mesh, onLine, line, [ring])).toBeNull();
    const unknown = { ...onLine, coords: new Map([[1, [1, 0] as const]]) };
    // nodes of other parts (not in the 2D model) are ignored
    expect(symmetryRefusal(constraint('symmetry'), mesh, unknown, line, [ring])).toBeNull();
  });

  it('a displacement support is a symmetry condition only when it fixes the normal dof alone to 0', () => {
    const refused = (dofs: Record<string, number>): boolean =>
      symmetryRefusal(constraint('displacement', dofs), mesh, model, line, [ring]) !== null;
    expect(refused({ uy: 0 })).toBe(false);
    expect(refused({ uy: 0, ux: 0 })).toBe(true);
    expect(refused({ uy: 0.1 })).toBe(true);
    expect(refused({ ux: 0 })).toBe(true);
    expect(symmetryRefusal(constraint('displacement'), mesh, model, line, [ring])).not.toBeNull();
  });
});
