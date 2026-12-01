/** compute_k_from_fe on plane-strain (CPE) meshes: exact Williams / Westergaard fields, the E' and Kolosov kappa of plane strain, and the plane-strain thermal eigenstrain. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { interactionIntegral, isIntegralFailure } from '@cae/fracture/interactionIntegral';
import type { PlaneThermal } from '@cae/fracture/thermalExpansion';
import { planeBlockOf, type PlaneElementType } from '@cae/fracture/planeElements';
import { effectiveModulus, type Material2D } from '@cae/fracture/williams';
import { code, data } from './support';
import { feK, type FeKOptions } from './feKFixtures';
import { seamedGrid, williamsDisplacement } from './ringFixtures';

const tip = { x: 0, y: 0 };
const K_REF = 50 * Math.sqrt(Math.PI * 0.001);
const ALPHA = 12e-6;
const strain: Material2D = { E: 210000, nu: 0.3, state: 'plane_strain' };
function compute(options: FeKOptions, params: Record<string, unknown> = {}): ReturnType<typeof execute> {
  const fixture = feK({ state: 'plane_strain', ...options });
  return execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx);
}
const KI = (result: ReturnType<typeof execute>): number => data(result)['KIMPaSqrtM'] as number;
const KII = (result: ReturnType<typeof execute>): number => data(result)['KIIMPaSqrtM'] as number;

describe('plane-strain constants', () => {
  it('E-prime is E / (1 - nu^2), the plane-stress one E', () => {
    expect(effectiveModulus(strain)).toBeCloseTo(210000 / (1 - 0.09), 6);
    expect(effectiveModulus({ ...strain, state: 'plane_stress' })).toBe(210000);
  });

  it('reads the state from the element family and the shape from the number', () => {
    expect(planeBlockOf('CPE6')).toEqual({ shape: 'CPS6', state: 'plane_strain' });
    expect(planeBlockOf('CPS4')).toEqual({ shape: 'CPS4', state: 'plane_stress' });
    for (const other of ['C3D4', 'S8', 'CPE5', 'CPX8', 'CPE']) expect(planeBlockOf(other), other).toBeNull();
  });
});

describe('interaction integral, plane strain, exact Williams fields', () => {
  it.each<[PlaneElementType, number]>([
    ['CPS3', 0.03],
    ['CPS4', 0.01],
    ['CPS6', 0.01],
    ['CPS8', 0.005],
  ])('mixed-mode K_I = 1.5, K_II = -0.7 on %s elements to %f on every ring (kappa = 3 - 4 nu)', (type, tolerance) => {
    const model = seamedGrid({ type, cells: 8, half: 0.5, displacement: williamsDisplacement(1.5, -0.7, strain) });
    const rings = interactionIntegral(model, { tip: [0, 0], angle: 0, material: strain }, 3);
    if (isIntegralFailure(rings)) throw new Error(rings.message);
    for (const ring of rings) {
      expect(Math.abs(ring.KI / 1.5 - 1)).toBeLessThan(tolerance);
      expect(Math.abs(ring.KII / -0.7 - 1)).toBeLessThan(tolerance);
      expect(ring.J).toBeCloseTo((ring.KI ** 2 + ring.KII ** 2) / effectiveModulus(strain), 12);
    }
  });

  it('the plane-stress kappa would be wrong: a plane-strain field read as plane stress misses K by more than 2 %', () => {
    const model = seamedGrid({ type: 'CPS8', cells: 8, half: 0.5, displacement: williamsDisplacement(1, 0, strain) });
    const rings = interactionIntegral(model, { tip: [0, 0], angle: 0, material: { ...strain, state: 'plane_stress' } }, 3);
    if (isIntegralFailure(rings)) throw new Error('unexpected');
    expect(Math.abs((rings[1]?.KI ?? 0) - 1)).toBeGreaterThan(0.02);
  });
});

describe('compute_k_from_fe on a CPE mesh', () => {
  it('recovers the Westergaard centre-crack K_I of the plane-strain field, reports plane strain and J = K^2 (1 - nu^2) / E', () => {
    const fixture = feK({ state: 'plane_strain' });
    const before = JSON.stringify(fixture.doc);
    const result = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(code(result)).toBeUndefined();
    expect(result.affected).toEqual([]);
    expect(result.document).toEqual(fixture.doc);
    expect(JSON.stringify(fixture.doc)).toBe(before);
    expect(Math.abs(KI(result) / fixture.exactK - 1)).toBeLessThan(0.005);
    expect(Math.abs(KII(result)) / fixture.exactK).toBeLessThan(0.005);
    expect(data(result)).toMatchObject({ state: 'plane_strain', unverified: false, reviewRequired: true });
    expect(result.summary).toContain('plane strain');
    const J = ((KI(result) ** 2 * (1 - 0.09)) / 210000) * 1e6;
    expect(Math.abs((data(result)['J_NPerM'] as number) / J - 1)).toBeLessThan(1e-9);
  });

  it.each([3, 4, 6, 8] as const)('works on CPE%i elements', (nodes) => {
    const type = `CPS${nodes}` as PlaneElementType;
    const result = compute({ grid: { type, cells: nodes === 3 ? 12 : 10 } });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result) / K_REF - 1)).toBeLessThan(nodes === 3 ? 0.03 : 0.01);
  });

  it('a plane-strain field on CPS (plane stress) blocks is a different K: the state follows the element family', () => {
    const asStress = compute({ blockType: 'CPS8' }, { maxSpreadPct: 50 });
    const asStrain = compute({});
    expect(Math.abs(KI(asStrain) / K_REF - 1)).toBeLessThan(0.005);
    expect(code(asStress) === undefined && Math.abs(KI(asStress) / K_REF - 1)).not.toBeLessThan(0.01);
    expect(data(asStress)['state']).toBe('plane_stress');
  });

  it('refuses a mesh that mixes plane-stress and plane-strain blocks', () => {
    const result = compute({ twoBlocks: true, secondBlockType: 'CPS8' });
    expect(code(result)).toBe('FRC_MESH_UNSUPPORTED');
    expect(result.summary).toContain('mixes plane-stress (CPS) and plane-strain (CPE)');
    expect(result.document).toEqual(feK({ state: 'plane_strain', twoBlocks: true, secondBlockType: 'CPS8' }).doc);
  });
});

describe('plane-strain thermal eigenstrain (1 + nu) alpha dT', () => {
  const free: FeKOptions = { thermal: 'uniform', freeExpansion: true, mechanical: false };

  it.each([
    ['uniform dT', {}, 1e-6],
    ['linear gradient', { thermal: 'expression' as const }, 5e-4],
    ['cooling', { thermal: 'cooled' as const }, 1e-6],
    ['rising CTE', { cteVariable: true }, 1e-6],
  ])('free thermal expansion has K = 0: %s', (_name, extra, tolerance) => {
    const result = compute({ ...free, ...extra });
    expect(code(result)).toBeUndefined();
    expect(Math.abs(KI(result)) / K_REF).toBeLessThan(tolerance);
    expect(Math.abs(KII(result)) / K_REF).toBeLessThan(tolerance);
    expect(data(result)).toMatchObject({ state: 'plane_strain', thermal: { orthotropic: false } });
    expect(result.summary).toContain('plane strain');
  });

  it('the nu alpha dT part is essential: the eigenstrain eps_th alone (outOfPlane nu = 0) on the plane-strain free-expansion field leaves K far from 0', () => {
    const constant = { kelvin: [], alpha: [ALPHA] };
    const [dT, shear] = [100, 0.3];
    // exact free expansion of eps* = (1 + nu) alpha dT: u = (1 + nu) alpha dT (x, y)
    const model = seamedGrid({
      type: 'CPS8',
      cells: 8,
      half: 0.5,
      displacement: (x, y) => [(1 + shear) * ALPHA * dT * x, (1 + shear) * ALPHA * dT * y],
    });
    const nodes = [...model.coords.keys()];
    const thermalOf = (nu: number): PlaneThermal => ({
      temperature: new Map(nodes.map((id) => [id, 293.15 + dT])),
      referenceK: 293.15,
      axisAngle: 0,
      axes: [constant, constant],
      outOfPlane: { series: constant, nu },
    });
    const kOf = (nu: number): number => {
      const rings = interactionIntegral({ ...model, thermal: thermalOf(nu) }, { tip: [0, 0], angle: 0, material: strain }, 3);
      if (isIntegralFailure(rings)) throw new Error(rings.message);
      return Math.abs(rings[1]?.KI ?? 0);
    };
    expect(kOf(0.3) / K_REF).toBeLessThan(1e-4);
    expect(kOf(0) / K_REF).toBeGreaterThan(1e-2);
  });

  it('keeps the mechanical K when the expansion is free', () => {
    const result = compute({ ...free, mechanical: true });
    expect(Math.abs(KI(result) / K_REF - 1)).toBeLessThan(0.005);
  });

  it.each([
    ['axes on the document axes', {}],
    ['material axes at 30 degrees', { materialAngleDeg: 30 }],
    ['gradient, axes at 30 degrees', { thermal: 'expression' as const, materialAngleDeg: 30 }],
  ])(
    'orthotropic CTE (alpha1 8e-6, alpha2 16e-6, alpha3 30e-6 out of plane, eigenstrain alpha_i + nu alpha_3): K = 0, %s',
    (_name, extra) => {
      const result = compute({ ...free, alphas: [8e-6, 16e-6, 30e-6], ...extra });
      expect(code(result)).toBeUndefined();
      const tolerance = 'thermal' in extra ? 5e-4 : 1e-6;
      expect(Math.abs(KI(result)) / K_REF).toBeLessThan(tolerance);
      expect(Math.abs(KII(result)) / K_REF).toBeLessThan(tolerance);
      expect(data(result)['thermal']).toMatchObject({ orthotropic: true });
    },
  );
});

describe('plane-strain thermal refusals', () => {
  const free: FeKOptions = { thermal: 'uniform', freeExpansion: true, mechanical: false };

  it.each([
    ['an orthotropic stiffness', { directionalStiffness: true }],
    ['E / nu depending on temperature', { tabulatedE: true }],
    ['a CTE without a basis', { noCteBasis: true }],
  ])('refuses %s with FRC_THERMAL_IN_DOMAIN and leaves the document unchanged', (_name, extra) => {
    const fixture = feK({ ...free, state: 'plane_strain', ...extra });
    const result = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(code(result)).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(result.affected).toEqual([]);
    expect(result.document).toEqual(fixture.doc);
  });

  it('the integral refuses a thermal model whose state disagrees with the material, both ways', () => {
    const constant = { kelvin: [], alpha: [1e-5] };
    const model = seamedGrid({ type: 'CPS4', cells: 4, half: 1, displacement: () => [0, 0] });
    const thermal = { temperature: new Map<number, number>(), referenceK: 293, axisAngle: 0, axes: [constant, constant] as const };
    const asStrain = interactionIntegral({ ...model, thermal }, { tip: [0, 0], angle: 0, material: strain }, 3);
    expect(isIntegralFailure(asStrain) && asStrain.code).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(isIntegralFailure(asStrain) && asStrain.message).toContain('out-of-plane CTE');
    const withOut = { ...thermal, outOfPlane: { series: constant, nu: 0.3 } };
    const asStress = interactionIntegral(
      { ...model, thermal: withOut },
      { tip: [0, 0], angle: 0, material: { ...strain, state: 'plane_stress' } },
      3,
    );
    expect(isIntegralFailure(asStress) && asStress.code).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(isIntegralFailure(asStress) && asStress.message).toContain('no out-of-plane CTE');
  });
});
