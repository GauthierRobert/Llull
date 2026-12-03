/** compute_k_from_fe with an orthotropic stiffness (elastic_orthotropic default set): exact near-tip fields through the command, thermal strain, refusals. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { orthotropicElasticOf } from '@cae/fracture/orthotropicMaterial';
import { expansionAt } from '@cae/fracture/thermalExpansion';
import { thermalStrainOf } from '@cae/fracture/thermalStrain';
import type { FeMeshArtifact } from '@core/model/analysis';
import { orthotropicPlane } from '@cae/fracture/orthotropicPlane';
import { code, data, relative } from './support';
import { feK, type FeKOptions } from './feKFixtures';

/** Unidirectional ply (MPa), strongly anisotropic and positive definite. */
const PLY: OrthotropicConstants = { E1: 140000, E2: 10000, E3: 10000, nu12: 0.3, nu13: 0.3, nu23: 0.4, G12: 5000, G13: 5000, G23: 3600 };
const ISOTROPIC: OrthotropicConstants = {
  E1: 210000,
  E2: 210000,
  E3: 210000,
  nu12: 0.3,
  nu13: 0.3,
  nu23: 0.3,
  G12: 80769.23076923077,
  G13: 80769.23076923077,
  G23: 80769.23076923077,
};
const tip = { x: 0, y: 0 };
const K_REF = 50 * Math.sqrt(Math.PI * 0.001);
const KI = (result: ReturnType<typeof execute>): number => data(result)['KIMPaSqrtM'] as number;
const KII = (result: ReturnType<typeof execute>): number => data(result)['KIIMPaSqrtM'] as number;

function compute(options: FeKOptions, params: Record<string, unknown> = {}): ReturnType<typeof execute> {
  const fixture = feK(options);
  return execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx);
}

/** Material axes other than the document axes are recorded by the thermo-mechanical set-up: a thermo_static case at the reference temperature, no CTE. */
const axes = (angle: number): FeKOptions => ({ thermal: 'reference', noCte: true, materialAngleDeg: angle });

describe('compute_k_from_fe: orthotropic stiffness, exact Sih-Paris-Irwin near-tip fields', () => {
  it.each([
    ['plane stress, axes on the document axes', { orthotropic: PLY }],
    ['plane strain, axes on the document axes', { orthotropic: PLY, state: 'plane_strain' as const }],
    ['plane stress, axes at 35 degrees', { orthotropic: PLY, ...axes(35) }],
    ['plane strain, axes at -70 degrees', { orthotropic: PLY, state: 'plane_strain' as const, ...axes(-70) }],
    ['plane stress, crack at 40 degrees, axes at 75 degrees', { orthotropic: PLY, grid: { angle: (40 * Math.PI) / 180 }, ...axes(75) }],
  ])('recovers K_I and a mixed K_II, J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2: %s', (_name, extra) => {
    const options: FeKOptions = { ...extra, orthotropicKII: 20 };
    const result = compute(options, extra.grid === undefined ? {} : { crackAngleDeg: 40 });
    expect(code(result)).toBeUndefined();
    const sqrtMm = Math.sqrt(1000);
    expect(relative(KI(result), K_REF)).toBeLessThan(0.015);
    expect(relative(KII(result) * sqrtMm, 20)).toBeLessThan(0.02);
    expect(data(result)['material']).toMatchObject({ kind: 'orthotropic', E1: 140000, E2: 10000, unit: 'MPa' });
    const state = options.state ?? 'plane_stress';
    const psi = (((options.materialAngleDeg ?? 0) - (options.grid === undefined ? 0 : 40)) * Math.PI) / 180;
    const plane = orthotropicPlane(PLY, state, psi);
    if (typeof plane === 'string') throw new Error(plane);
    const [kI, kII] = [KI(result) * sqrtMm, KII(result) * sqrtMm];
    // J in N/m: (c K^2) in N / mm times 1000
    const expected = (plane.release.c11 * kI * kI + plane.release.c12 * kI * kII + plane.release.c22 * kII * kII) * 1000;
    expect(relative(data(result)['J_NPerM'] as number, expected)).toBeLessThan(1e-9);
  });

  it('an isotropic elastic_orthotropic set takes the isotropic path: the same K and the isotropic material record', () => {
    const plain = compute({});
    const result = compute({ orthotropic: ISOTROPIC });
    expect(KI(result)).toBe(KI(plain));
    expect(KII(result)).toBe(KII(plain));
    expect(data(result)['J_NPerM']).toBe(data(plain)['J_NPerM']);
    expect(data(result)['material']).toEqual({ E: 210000, nu: 0.3, unit: 'MPa' });
  });

  it('a symmetric half-model of an aligned material gives K_I and K_II = 0; with the axes off the crack it is refused FRC_SYMMETRY_UNSUPPORTED', () => {
    const aligned = compute({ orthotropic: PLY, grid: { upperOnly: true }, edgeSupport: 'symmetry' });
    expect(code(aligned)).toBeUndefined();
    expect(data(aligned)['halfModel']).toBe(true);
    expect(relative(KI(aligned), K_REF)).toBeLessThan(0.015);
    expect(KII(aligned)).toBe(0);
    const rotated = compute({ orthotropic: PLY, grid: { upperOnly: true }, edgeSupport: 'symmetry', ...axes(30) });
    expect(code(rotated)).toBe('FRC_SYMMETRY_UNSUPPORTED');
    expect(rotated.summary).toContain('a16 = a26 = 0');
  });

  it('is pure: the document is returned unchanged and not mutated', () => {
    const fixture = feK({ orthotropic: PLY });
    const before = JSON.stringify(fixture.doc);
    const result = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(result.document).toBe(fixture.doc);
    expect(result.affected).toEqual([]);
    expect(JSON.stringify(fixture.doc)).toBe(before);
  });
});

describe('compute_k_from_fe: orthotropic stiffness refusals leave the document unchanged', () => {
  const refused = (options: FeKOptions): ReturnType<typeof execute> => {
    const fixture = feK(options);
    const result = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(result.document).toBe(fixture.doc);
    expect(result.affected).toEqual([]);
    return result;
  };

  it('refuses a rotated part with an orthotropic stiffness and no material orientation, naming set_material_orientation', () => {
    const result = refused({ orthotropic: PLY, thermal: 'reference', noCte: true, rotatePartDeg: 30 });
    expect(code(result)).toBe('FRC_PARAMS_INVALID');
    expect(result.summary).toContain('TMC_ORIENTATION_REQUIRED');
    expect(result.summary).toContain('orthotropic stiffness');
  });

  it('refuses a material axis out of the model plane', () => {
    const result = refused({
      orthotropic: PLY,
      thermal: 'reference',
      noCte: true,
      materialAngleDeg: 0,
      materialAxes: { axis1: [1, 0, 0.3], axis2: [0, 1, 0] },
    });
    expect(code(result)).toBe('FRC_PARAMS_INVALID');
    expect(result.summary).toContain('leave the model plane');
  });

  it('reads a transversely isotropic set as its orthotropic expansion (isotropy plane 12) and flags it constant', () => {
    const quantity = (value: number, unit: string): { value: number; unit: string } => ({ value, unit });
    const base = feK({}).doc;
    const added = execute(base, 'add_material_model', {
      material: 'steel',
      id: 'ti',
      model: {
        kind: 'elastic_transversely_isotropic',
        isotropyPlane: '12',
        Ep: quantity(150, 'GPa'),
        Et: quantity(10, 'GPa'),
        nuP: quantity(0.3, '1'),
        nuPT: quantity(0.25, '1'),
        Gt: quantity(5, 'GPa'),
      },
      basis: 'company',
      source: { citation: 'synthetic test fixture' },
    }).document;
    const doc = execute(added, 'define_constitutive_set', {
      material: 'steel',
      set: { id: 'tset', elastic: 'ti' },
      makeDefault: true,
    }).document;
    const material = doc.materials['steel'];
    if (material === undefined) throw new Error('fixture');
    const found = orthotropicElasticOf(material, 'steel', 293.15);
    if (found === null || 'message' in found) throw new Error('fixture');
    expect(found.constant).toBe(true);
    expect(found.constants).toMatchObject({ E1: 150000, E2: 150000, E3: 10000, nu12: 0.3, nu13: 0.25, G13: 5000 });
    expect(found.constants.G12).toBeCloseTo(150000 / 2.6, 6);
  });

  it('reads no orthotropic constants from a stiffness that is not positive definite, and none from other laws', () => {
    const fixture = feK({ orthotropic: PLY });
    const material = fixture.doc.materials['steel'];
    if (material === undefined) throw new Error('fixture');
    const broken = (material.materialModels ?? []).map((model) =>
      model.model.kind === 'elastic_orthotropic' ? { ...model, model: { ...model.model, nu12: { value: 5, unit: '1' } } } : model,
    );
    expect(orthotropicElasticOf({ ...material, materialModels: broken }, 'steel', 293.15)).toEqual({
      message: expect.stringContaining('not positive definite'),
    });
    const isotropic = feK({}).doc.materials['steel'];
    expect(isotropic === undefined ? null : orthotropicElasticOf(isotropic, 'steel', 293.15)).toBeNull();
    expect(orthotropicElasticOf({ ...material, constitutiveSets: [] }, 'steel', 293.15)).toBeNull();
  });
});

describe('compute_k_from_fe: orthotropic stiffness with thermal strain', () => {
  const free = (extra: FeKOptions): FeKOptions => ({
    orthotropic: PLY,
    thermal: 'uniform',
    alphas: [8e-6, 16e-6, 12e-6],
    freeExpansion: true,
    mechanical: false,
    ...extra,
  });

  it.each([
    ['plane stress, uniform dT, axes on the document axes', {}, 1e-6],
    ['plane stress, uniform dT, axes at 30 degrees', { materialAngleDeg: 30 }, 1e-6],
    ['plane stress, linear gradient, axes at 30 degrees', { thermal: 'expression' as const, materialAngleDeg: 30 }, 5e-4],
    [
      'plane strain, uniform dT (eigenstrain eps_th - a_p3 alpha_3 dT / a33), axes at 30 degrees',
      { state: 'plane_strain' as const, materialAngleDeg: 30 },
      3e-6,
    ],
    [
      'plane strain, linear gradient, axes at -50 degrees',
      { state: 'plane_strain' as const, thermal: 'expression' as const, materialAngleDeg: -50 },
      5e-4,
    ],
  ])('free thermal expansion in an orthotropic body has K = 0: %s', (_name, extra, tolerance) => {
    const result = compute(free(extra));
    expect(code(result), result.summary).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(tolerance);
    expect(Math.abs(KII(result)) / K_REF).toBeLessThan(tolerance);
    expect(data(result)['thermal']).toMatchObject({ orthotropic: true });
  });

  it('the plane-strain eigenstrain with a coupling k1 = k2 = nu is the isotropic nu alpha_3 one; unequal k_i add the rotated diag(k1, k2) with a shear part', () => {
    const series = { kelvin: [], alpha: [1e-5] };
    const base = { temperature: new Map<number, number>(), referenceK: 293, axisAngle: 0.9, axes: [series, series] as const };
    const isotropic = expansionAt({ ...base, outOfPlane: { series, nu: 0.3 } }, 393, 0.4);
    const equal = expansionAt({ ...base, outOfPlane: { series, nu: 0.3, axisCoupling: [0.3, 0.3] } }, 393, 0.4);
    isotropic.strain.forEach((value, i) => expect(equal.strain[i]).toBeCloseTo(value, 17));
    isotropic.rate.forEach((value, i) => expect(equal.rate[i]).toBeCloseTo(value, 17));
    const coupled = expansionAt({ ...base, outOfPlane: { series, nu: 0.3, axisCoupling: [0.1, 0.5] } }, 393, 0.4);
    const [psi, e3] = [0.5, 1e-5 * 100];
    const [c2, s2, cs] = [Math.cos(psi) ** 2, Math.sin(psi) ** 2, Math.sin(psi) * Math.cos(psi)];
    expect(coupled.strain[0]).toBeCloseTo(e3 * (1 + 0.1 * c2 + 0.5 * s2), 15);
    expect(coupled.strain[1]).toBeCloseTo(e3 * (1 + 0.1 * s2 + 0.5 * c2), 15);
    expect(coupled.strain[2]).toBeCloseTo(e3 * (0.1 - 0.5) * cs, 15);
    expect(Math.abs(coupled.strain[2])).toBeGreaterThan(1e-7);
  });

  it('keeps the mechanical K when the expansion is free (stiffness and CTE both orthotropic)', () => {
    const result = compute(free({ mechanical: true, materialAngleDeg: 30 }));
    expect(code(result)).toBeUndefined();
    expect(relative(KI(result), K_REF)).toBeLessThan(0.015);
  });

  it('refuses an orthotropic stiffness that refers to a property model (it may depend on temperature) under a thermal field', () => {
    const fixture = feK(free({}));
    const analysis = fixture.doc.analysis?.cases[fixture.analysisId];
    const defined = execute(fixture.doc, 'define_property_model', {
      material: 'steel',
      model: {
        id: 'E1ref',
        property: 'E',
        unit: 'MPa',
        form: { kind: 'constant', value: 140000 },
        variables: [],
        validity: [],
        basis: 'typical',
        source: { citation: 'synthetic test fixture' },
      },
    }).document;
    const material = defined.materials['steel'];
    if (material === undefined || analysis === undefined) throw new Error('fixture');
    const models = (material.materialModels ?? []).map((model) =>
      model.model.kind === 'elastic_orthotropic' ? { ...model, model: { ...model.model, E1: { propertyModelId: 'E1ref' } } } : model,
    );
    const doc = { ...defined, materials: { ...defined.materials, steel: { ...material, materialModels: models } } };
    const orthotropic = orthotropicElasticOf(doc.materials['steel'] ?? material, 'steel', 293.15);
    if (orthotropic === null || 'message' in orthotropic) throw new Error('fixture');
    expect(orthotropic).toMatchObject({ constant: false });
    expect(orthotropic.constants.E1).toBe(140000);
    const mesh = { unitSystem: 'N-mm-t-s', nodes: [[1, 0, 0, 0]], blocks: [] } as unknown as FeMeshArtifact;
    const refusal = thermalStrainOf(doc, analysis, mesh, 'steel', null, { state: 'plane_stress', nu: 0.3, orthotropic });
    expect(refusal).toMatchObject({ code: 'FRC_THERMAL_IN_DOMAIN' });
    expect(JSON.stringify(refusal)).toContain('literal constants');
  });
});
