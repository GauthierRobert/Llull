import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { thermalStrainOf } from '@cae/fracture/thermalStrain';
import type { FeMeshArtifact } from '@core/model/analysis';
import { code, data, relative } from './support';
import { feK, type FeKOptions } from './feKFixtures';

const PLANE_STRESS = { state: 'plane_stress', nu: 0.3 } as const;

const tip = { x: 0, y: 0 };
function compute(options: FeKOptions, params: Record<string, unknown> = {}): ReturnType<typeof execute> {
  const fixture = feK(options);
  return execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx);
}
const K_REF = 50 * Math.sqrt(Math.PI * 0.001);
const KI = (result: ReturnType<typeof execute>): number => data(result)['KIMPaSqrtM'] as number;
const KII = (result: ReturnType<typeof execute>): number => data(result)['KIIMPaSqrtM'] as number;
const ALPHAS = [8e-6, 16e-6, 12e-6] as const;

describe('compute_k_from_fe: temperature-dependent CTE', () => {
  it('a uniformly heated stress-free plate with a rising CTE (secant 11.4e-6 over 20..120 degC) has K = 0', () => {
    const result = compute({ thermal: 'uniform', cteVariable: true, freeExpansion: true, mechanical: false });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(1e-6);
    expect(data(result)['thermal']).toMatchObject({ temperatureDependent: true, orthotropic: false, minK: 393.15, maxK: 393.15 });
    expect((data(result)['thermal'] as { alphaPerK: number }).alphaPerK).toBeCloseTo(11.4e-6, 12);
    expect(result.summary).toContain('temperature dependent');
  });
});

describe('compute_k_from_fe: cooling below the reference', () => {
  it('reports the CTE from the cold end of the field and keeps K = 0 for a free contraction', () => {
    const result = compute({ thermal: 'cooled', cteVariable: true, freeExpansion: true, mechanical: false });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(1e-6);
    expect(data(result)['thermal']).toMatchObject({ temperatureDependent: true, minK: 278.15, maxK: 278.15 });
    expect((data(result)['thermal'] as { alphaPerK: number }).alphaPerK).toBeCloseTo(10.25e-6, 12);
  });
});

describe('compute_k_from_fe: orthotropic in-plane CTE, isotropic stiffness', () => {
  const options: FeKOptions = { thermal: 'uniform', alphas: ALPHAS, freeExpansion: true, mechanical: false };

  it.each([
    ['uniform dT, axes on the document axes', {}],
    ['linear gradient, axes on the document axes', { thermal: 'expression' as const }],
    ['uniform dT, material axes at 30 degrees', { materialAngleDeg: 30 }],
    ['linear gradient, material axes at 30 degrees', { thermal: 'expression' as const, materialAngleDeg: 30 }],
  ])('free thermal expansion gives K = 0: %s', (_name, extra) => {
    const result = compute({ ...options, ...extra });
    expect(code(result)).toBeUndefined();
    const tolerance = 'thermal' in extra ? 5e-4 : 1e-6;
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(tolerance);
    expect(Math.abs(KII(result)) / K_REF).toBeLessThan(tolerance);
    expect(data(result)['thermal']).toMatchObject({ orthotropic: true, temperatureDependent: false });
  });

  it('reports both in-plane CTEs and keeps the mechanical K when the expansion is free', () => {
    const result = compute({ ...options, mechanical: true, materialAngleDeg: 30 });
    expect(data(result)['thermal']).toMatchObject({ alphaPerK: 8e-6, alpha2PerK: 16e-6 });
    expect(result.summary).toContain('alpha = 8.000e-6 / 1.600e-5 /K');
    expect(relative(KI(result), KI(compute({})))).toBeLessThan(5e-4);
  });

  it('equal directional CTEs equal the isotropic CTE in a restrained plate', () => {
    const isotropic = compute({ thermal: 'expression' }, { maxSpreadPct: 1e30 });
    const directional = compute({ thermal: 'expression', alphas: [12e-6, 12e-6, 12e-6] }, { maxSpreadPct: 1e30 });
    expect(KI(directional)).toBeCloseTo(KI(isotropic), 9);
    expect(KII(directional)).toBeCloseTo(KII(isotropic), 9);
  });

  it('the material orientation matters: a restrained plate gives a different K for axes at 0 and 90 degrees', () => {
    const [along, across] = [
      compute({ thermal: 'expression', alphas: ALPHAS }, { maxSpreadPct: 1e30 }),
      compute({ thermal: 'expression', alphas: ALPHAS, materialAngleDeg: 90 }, { maxSpreadPct: 1e30 }),
    ];
    expect(Math.abs(KI(along) - KI(across))).toBeGreaterThan(1e-3 * K_REF);
  });

  it('a temperature-dependent orthotropic CTE: free uniform expansion has K = 0 and both axes use their own table', () => {
    const result = compute({ ...options, cteVariable: true, materialAngleDeg: 30 });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(1e-6);
    expect(data(result)['thermal']).toMatchObject({ orthotropic: true, temperatureDependent: true });
  });
});

describe('compute_k_from_fe: thermal refusals', () => {
  it('refuses E / nu that depend on temperature over the field range (C not constant in the domain)', () => {
    const result = compute({ thermal: 'uniform', tabulatedE: true, freeExpansion: true, mechanical: false });
    expect(code(result)).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(result.summary).toContain('depend on temperature over the field range: C is not constant in the domain');
    expect(code(compute({ thermal: 'reference', tabulatedE: true }))).toBeUndefined();
  });

  it('refuses parts of one material with different material directions', () => {
    const fixture = feK({ thermal: 'uniform', alphas: ALPHAS });
    const entityId = Object.keys(fixture.doc.entities)[0] ?? '';
    const box = fixture.doc.entities[entityId];
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    if (box === undefined || analysis?.thermomech === undefined) throw new Error('fixture');
    const doc = { ...fixture.doc, entities: { ...fixture.doc.entities, ghost: { ...box, id: 'ghost' } } };
    const orientations = { [entityId]: { axis1: [1, 0, 0], axis2: [0, 1, 0] }, ghost: { axis1: [0, 1, 0], axis2: [-1, 0, 0] } } as never;
    const edited = { ...analysis, thermomech: { ...analysis.thermomech, orientations } };
    const mesh = {
      unitSystem: 'N-mm-t-s',
      nodes: [[1, 0, 0, 0]],
      blocks: [
        { type: 'CPS8', entityId, elements: [] },
        { type: 'CPS8', entityId: 'ghost', elements: [] },
      ],
    } as unknown as FeMeshArtifact;
    const result = thermalStrainOf(doc, edited, mesh, 'steel', null, PLANE_STRESS);
    expect(result).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(result)).toContain('different material directions');
  });

  it('refuses a non-finite CTE table', () => {
    const fixture = feK({ thermal: 'uniform', cteVariable: true });
    const material = fixture.doc.materials['steel'];
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    if (material === undefined || analysis === undefined) throw new Error('fixture');
    const models = (material.propertyModels ?? []).map((model) =>
      model.property === 'cte' ? ({ ...model, form: { kind: 'constant', value: Number.NaN } } as never) : model,
    );
    const doc = { ...fixture.doc, materials: { ...fixture.doc.materials, steel: { ...material, propertyModels: models } } };
    const mesh = { unitSystem: 'N-mm-t-s', nodes: [[1, 0, 0, 0]], blocks: [] } as unknown as FeMeshArtifact;
    expect(thermalStrainOf(doc, analysis, mesh, 'steel', null, PLANE_STRESS)).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
  });

  it('refuses a directional E on a material with an isotropic CTE too', () => {
    const result = compute({ thermal: 'uniform', directionalStiffness: true, freeExpansion: true });
    expect(code(result)).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(result.summary).toContain('orthotropic stiffness');
  });

  it('refuses an orthotropic stiffness by name', () => {
    const result = compute({ thermal: 'uniform', alphas: ALPHAS, directionalStiffness: true, freeExpansion: true });
    expect(code(result)).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(result.summary).toContain('orthotropic stiffness');
  });

  it('refuses an orthotropic CTE with a direction missing, naming it', () => {
    const fixture = feK({ thermal: 'uniform', alphas: ALPHAS });
    const material = fixture.doc.materials['steel'];
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    if (material === undefined || analysis === undefined) throw new Error('fixture');
    const models = (material.propertyModels ?? []).filter((model) => model.direction !== '3');
    const doc = { ...fixture.doc, materials: { ...fixture.doc.materials, steel: { ...material, propertyModels: models } } };
    const mesh = { unitSystem: 'N-mm-t-s', nodes: [[1, 0, 0, 0]], blocks: [] } as unknown as FeMeshArtifact;
    const result = thermalStrainOf(doc, analysis, mesh, 'steel', null, PLANE_STRESS);
    expect(result).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(result)).toContain('TMC_CTE_ORTHO_INCOMPLETE');
  });

  /** thermalStrainOf on an edited document: editing a set-up invalidates the stored results, so the refusal is read from the thermal step itself. */
  function thermalOf(edit: (fixture: ReturnType<typeof feK>, entityId: string) => ReturnType<typeof feK>['doc']): unknown {
    const fixture = feK({ thermal: 'uniform', alphas: ALPHAS });
    const entityId = Object.keys(fixture.doc.entities)[0] ?? '';
    const doc = edit(fixture, entityId);
    const analysis = doc.analysis?.cases[fixture.analysisId];
    if (analysis === undefined) throw new Error('fixture');
    const mesh = {
      unitSystem: 'N-mm-t-s',
      nodes: [[1, 0, 0, 0]],
      blocks: [{ type: 'CPS8', entityId, elements: [] }],
    } as unknown as FeMeshArtifact;
    return thermalStrainOf(doc, analysis, mesh, 'steel', null, PLANE_STRESS);
  }

  it('refuses material directions that leave the model plane', () => {
    const result = thermalOf(
      (fixture, entityId) =>
        execute(fixture.doc, 'set_material_orientation', { analysisId: fixture.analysisId, entityId, axis1: [0, 0, 1], axis2: [1, 0, 0] })
          .document,
    );
    expect(result).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(result)).toContain('leave the model plane');
  });

  it('refuses a rotated part with an orthotropic CTE and no orientation', () => {
    const result = thermalOf((fixture, entityId) => {
      const entity = fixture.doc.entities[entityId];
      if (entity === undefined) throw new Error('fixture');
      return { ...fixture.doc, entities: { ...fixture.doc.entities, [entityId]: { ...entity, rotation: [0, 0, 0.5] as const } } };
    });
    expect(result).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(result)).toContain('set_material_orientation');
  });

  it('refuses a variable CTE without a stated basis and a CTE outside its validity, unchanged document', () => {
    const noBasis = compute({ thermal: 'uniform', cteVariable: true, noCteBasis: true });
    expect(code(noBasis)).toBe('FRC_THERMAL_IN_DOMAIN');
    const range = compute({ thermal: 'uniform', alphas: ALPHAS, cteValidityK: [273, 300] });
    expect(code(range)).toBe('FRC_THERMAL_IN_DOMAIN');
    const fixture = feK({ thermal: 'uniform', alphas: ALPHAS, cteValidityK: [273, 300] });
    const after = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(after.document).toBe(fixture.doc);
    expect(after.affected).toEqual([]);
  });
});
