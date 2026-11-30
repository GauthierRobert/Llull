import { describe, expect, it } from 'vitest';
import {
  interactionIntegral,
  isIntegralFailure,
  tipGroupOf,
  type PlaneElement,
  type PlaneModel,
  type RingResult,
} from '@cae/fracture/interactionIntegral';
import { auxField, effectiveModulus, type Material2D } from '@cae/fracture/williams';
import type { PlaneElementType } from '@cae/fracture/planeElements';
import { seamedGrid, westergaardDisplacement, williamsDisplacement, auxDerivative } from './ringFixtures';

const strain: Material2D = { E: 200000, nu: 0.3, state: 'plane_strain' };
const stress: Material2D = { E: 200000, nu: 0.3, state: 'plane_stress' };

const ringsOf = (result: ReturnType<typeof interactionIntegral>): readonly RingResult[] => {
  if (isIntegralFailure(result)) throw new Error(result.message);
  return result;
};

describe('auxiliary Williams fields', () => {
  it.each(['I', 'II'] as const)('du/dx1 of mode %s matches a finite difference of the displacement field', (mode) => {
    const [x, y, h] = [0.3, 0.2, 1e-6];
    const field = williamsDisplacement(mode === 'I' ? 1 : 0, mode === 'II' ? 1 : 0, strain);
    const analytic = auxDerivative(mode, x, y, strain);
    const [a, b] = [field(x + h, y, 1), field(x - h, y, 1)];
    expect(analytic.du1).toBeCloseTo((a[0] - b[0]) / (2 * h), 5);
    expect(analytic.du2).toBeCloseTo((a[1] - b[1]) / (2 * h), 5);
  });

  it('reports E prime for both states', () => {
    expect(effectiveModulus(stress)).toBe(200000);
    expect(effectiveModulus(strain)).toBeCloseTo(200000 / 0.91, 6);
    expect(auxField('I', 1, 0, stress).stress[0]).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 12);
  });
});

describe('interaction integral on closed-form fields', () => {
  it.each<[PlaneElementType, number]>([
    ['CPS4', 0.02],
    ['CPS8', 0.01],
    ['CPS3', 0.03],
    ['CPS6', 0.01],
  ])('recovers K_I = 1 and K_II = 0 of a pure Williams field (%s, tolerance %f)', (type, tolerance) => {
    const model = seamedGrid({ type, cells: 10, half: 1, displacement: williamsDisplacement(1, 0, strain) });
    const rings = ringsOf(interactionIntegral(model, { tip: [0, 0], angle: 0, material: strain }, 4));
    expect(rings).toHaveLength(4);
    for (const ring of rings) {
      expect(Math.abs(ring.KI - 1)).toBeLessThan(tolerance);
      expect(Math.abs(ring.KII)).toBeLessThan(tolerance);
      expect(ring.J).toBeCloseTo((ring.KI ** 2 + ring.KII ** 2) / effectiveModulus(strain), 12);
    }
  });

  it('separates the modes of a rotated mixed-mode crack (inclined crack in uniaxial tension, beta = 30 deg)', () => {
    const [sigma, a, beta] = [100, 0.01, Math.PI / 6];
    const KI = sigma * Math.sqrt(Math.PI * a) * Math.cos(beta) ** 2;
    const KII = sigma * Math.sqrt(Math.PI * a) * Math.sin(beta) * Math.cos(beta);
    const model = seamedGrid({
      type: 'CPS8',
      cells: 8,
      half: 0.5,
      angle: 0.7,
      tip: [3, -2],
      displacement: williamsDisplacement(KI, KII, stress),
    });
    const rings = ringsOf(interactionIntegral(model, { tip: [3, -2], angle: 0.7, material: stress }, 3));
    for (const ring of rings) {
      expect(Math.abs(ring.KI / KI - 1)).toBeLessThan(0.01);
      expect(Math.abs(ring.KII / KII - 1)).toBeLessThan(0.01);
    }
  });

  it.each([
    ['plane strain', strain],
    ['plane stress', stress],
  ])('centre crack in an infinite plate (Westergaard, %s): K_I = sigma sqrt(pi a) within 1.5 %% on every ring', (_name, material) => {
    const [sigma, a] = [50, 1];
    const exact = sigma * Math.sqrt(Math.PI * a);
    const model = seamedGrid({ type: 'CPS8', cells: 10, half: 0.5, displacement: westergaardDisplacement(sigma, a, material) });
    const rings = ringsOf(interactionIntegral(model, { tip: [0, 0], angle: 0, material }, 4));
    const errors = rings.map((ring) => Math.abs(ring.KI / exact - 1));
    expect(Math.max(...errors)).toBeLessThan(0.015);
    expect(Math.max(...rings.map((ring) => Math.abs(ring.KII))) / exact).toBeLessThan(0.015);
    const values = rings.map((ring) => ring.KI);
    expect((Math.max(...values) - Math.min(...values)) / exact).toBeLessThan(0.02);
  });
});

const tipElement = (model: PlaneModel): PlaneElement => {
  const tipNode = [...model.coords].find(([, point]) => point[0] === 0 && point[1] === 0)?.[0] ?? 0;
  const found = model.elements.find((element) => element.nodes.includes(tipNode));
  if (found === undefined) throw new Error('no tip element');
  return found;
};

describe('interaction integral refusals', () => {
  const base = { type: 'CPS4' as const, cells: 10, half: 1, displacement: williamsDisplacement(1, 0, strain) };
  const setup = { tip: [0, 0] as const, angle: 0, material: strain };

  it('refuses a tip that is not a node', () => {
    const result = interactionIntegral(seamedGrid(base), { ...setup, tip: [0.013, 0.007] }, 3);
    expect(isIntegralFailure(result) && result.code).toBe('FRC_TIP_NOT_FOUND');
  });

  it('refuses a mesh without the crack seam', () => {
    const result = interactionIntegral(seamedGrid({ ...base, noSeam: true }), setup, 3);
    expect(isIntegralFailure(result) && result.code).toBe('FRC_NO_CRACK_SEAM');
  });

  it('refuses a node without displacement and a tip node in no element', () => {
    const model = seamedGrid(base);
    const missing = new Map(model.displacement);
    missing.delete(tipElement(model).nodes[1] ?? 0);
    const noDisplacement = interactionIntegral({ ...model, displacement: missing }, setup, 3);
    expect(isIntegralFailure(noDisplacement) && noDisplacement.code).toBe('FRC_RESULTS_MISSING');
    const orphan = interactionIntegral({ ...model, elements: [] }, setup, 3);
    expect(isIntegralFailure(orphan) && orphan.code).toBe('FRC_TIP_NOT_FOUND');
  });

  it('refuses a degenerate element and an element with an unknown node; a reversed element is still integrated', () => {
    const model = seamedGrid(base);
    const [a, b] = [tipElement(model).nodes[0] ?? 0, tipElement(model).nodes[1] ?? 0];
    const flat = interactionIntegral({ ...model, elements: [...model.elements, { type: 'CPS3', nodes: [a, b, b] }] }, setup, 3);
    expect(isIntegralFailure(flat) && flat.code).toBe('FRC_MESH_UNSUPPORTED');
    const unknown = interactionIntegral({ ...model, elements: [...model.elements, { type: 'CPS3', nodes: [a, b, 99999] }] }, setup, 3);
    expect(isIntegralFailure(unknown) && unknown.code).toBe('FRC_MESH_UNSUPPORTED');
    const flipped = model.elements.map((element) => ({ ...element, nodes: [...element.nodes].reverse() }));
    const reversed = ringsOf(interactionIntegral({ ...model, elements: flipped }, setup, 3));
    expect(Math.abs((reversed[2]?.KI ?? 0) - 1)).toBeLessThan(0.01);
  });

  it('refuses a ring that reaches the free boundary of the mesh, and accepts the rings that do not', () => {
    const model = seamedGrid({ ...base, cells: 10, half: 0.5 });
    const result = interactionIntegral(model, setup, 8);
    expect(isIntegralFailure(result) && result.code).toBe('FRC_RING_OUTSIDE_MESH');
    expect(ringsOf(interactionIntegral(model, setup, 4))).toHaveLength(4);
  });

  it('refuses a ring domain across materials and tip elements of different materials', () => {
    const model = seamedGrid(base);
    const grouped = (split: (x: number) => string): PlaneModel => ({
      ...model,
      elements: model.elements.map((element) => {
        const x = element.nodes.reduce((sum, id) => sum + (model.coords.get(id)?.[0] ?? 0), 0) / element.nodes.length;
        return { ...element, group: split(x) };
      }),
    });
    const across = interactionIntegral(
      grouped((x) => (x > 0.3 ? 'b' : 'a')),
      setup,
      3,
    );
    expect(isIntegralFailure(across) && across.code).toBe('FRC_MULTI_MATERIAL_DOMAIN');
    const atTip = interactionIntegral(
      grouped((x) => (x > 0.01 ? 'b' : 'a')),
      setup,
      3,
    );
    expect(isIntegralFailure(atTip) && atTip.code).toBe('FRC_MULTI_MATERIAL_DOMAIN');
    expect(
      tipGroupOf(
        grouped(() => 'steel'),
        [0, 0],
      ),
    ).toEqual({ group: 'steel' });
    expect(
      ringsOf(
        interactionIntegral(
          grouped(() => 'steel'),
          setup,
          3,
        ),
      )[0]?.group,
    ).toBe('steel');
  });

  const cps8: readonly (readonly [number, number])[] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
    [0, -0.5],
    [0.5, 0],
    [0, 0.5],
    [-0.5, 0],
  ];
  it.each([
    ['an element straddling the crack line', 'CPS4', cps8.slice(0, 4)],
    ['a CPS8 element straddling the crack line', 'CPS8', cps8],
    [
      'a triangle with a vertex on the crack line',
      'CPS3',
      [
        [-0.5, 0],
        [0.5, 0.5],
        [0.5, -0.5],
      ],
    ],
    [
      'a CPS6 whose curved edge dips across the crack line behind the tip',
      'CPS6',
      [
        [-0.5, 0.1],
        [0.5, 0.1],
        [0, 0.6],
        [0, -0.2],
        [0.25, 0.35],
        [-0.25, 0.35],
      ],
    ],
  ] as const)('refuses %s', (_name, type, corners) => {
    const tipQuad: PlaneElement = { type: 'CPS4', nodes: [1, 2, 3, 4] };
    const straddle: PlaneElement = { type, nodes: corners.map((_, index) => 5 + index) };
    const points = [[0, 0], [1, 0], [1, 1], [0, 1], ...corners] as const;
    const coords = new Map(points.map((point, index) => [index + 1, point] as const));
    const displacement = new Map(points.map((_, index) => [index + 1, [0, 0] as const] as const));
    const result = interactionIntegral({ coords, displacement, elements: [tipQuad, straddle] }, setup, 3);
    expect(isIntegralFailure(result) && result.code).toBe('FRC_NO_CRACK_SEAM');
  });
});
