/** Interaction integral with the anisotropic auxiliary fields on closed-form Sih-Paris-Irwin solutions (no solver). */

import { describe, expect, it } from 'vitest';
import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { energyRelease, interactionIntegral, isIntegralFailure, type RingResult } from '@cae/fracture/interactionIntegral';
import { orthotropicPlane, type OrthotropicPlane } from '@cae/fracture/orthotropicPlane';
import type { PlaneElementType } from '@cae/fracture/planeElements';
import type { Material2D } from '@cae/fracture/williams';
import { orthotropicDisplacement, seamedGrid } from './ringFixtures';

const PLY: OrthotropicConstants = { E1: 140000, E2: 10000, E3: 10000, nu12: 0.3, nu13: 0.3, nu23: 0.4, G12: 5000, G13: 5000, G23: 3600 };
const deg = (value: number): number => (value * Math.PI) / 180;

const planeOf = (state: 'plane_stress' | 'plane_strain', psi: number): OrthotropicPlane => {
  const plane = orthotropicPlane(PLY, state, psi);
  if (typeof plane === 'string') throw new Error(plane);
  return plane;
};

const ringsOf = (result: ReturnType<typeof interactionIntegral>): readonly RingResult[] => {
  if (isIntegralFailure(result)) throw new Error(result.message);
  return result;
};

describe('interaction integral, orthotropic stiffness', () => {
  it.each<[string, 'plane_stress' | 'plane_strain', PlaneElementType, number, number]>([
    ['plane stress, axes along the crack, CPS8', 'plane_stress', 'CPS8', 0, 0.015],
    ['plane stress, axes at 35 degrees, CPS8', 'plane_stress', 'CPS8', deg(35), 0.015],
    ['plane strain, axes at -70 degrees, CPS8', 'plane_strain', 'CPS8', deg(-70), 0.015],
    ['plane stress, axes at 35 degrees, CPS4', 'plane_stress', 'CPS4', deg(35), 0.04],
    ['plane stress, axes at 35 degrees, CPS6', 'plane_stress', 'CPS6', deg(35), 0.015],
  ])('recovers a mixed-mode field K_I = 1.5, K_II = -0.7 and its J (%s)', (_name, state, type, psi, tolerance) => {
    const plane = planeOf(state, psi);
    const material: Material2D = { E: 1, nu: 0, state };
    const model = seamedGrid({ type, cells: 10, half: 1, displacement: orthotropicDisplacement(1.5, -0.7, plane) });
    const rings = ringsOf(interactionIntegral(model, { tip: [0, 0], angle: 0, material, orthotropic: plane }, 4));
    for (const ring of rings.slice(1)) {
      expect(Math.abs(ring.KI - 1.5) / 1.5).toBeLessThan(tolerance);
      expect(Math.abs(ring.KII + 0.7) / 0.7).toBeLessThan(tolerance);
      expect(ring.J / energyRelease({ tip: [0, 0], angle: 0, material, orthotropic: plane }, ring.KI, ring.KII)).toBeCloseTo(1, 12);
    }
  });

  it('recovers K in a crack frame rotated against the document axes (crack at 40 degrees, material axes at 75 degrees: psi = 35)', () => {
    const plane = planeOf('plane_stress', deg(35));
    const model = seamedGrid({
      type: 'CPS8',
      cells: 10,
      half: 1,
      angle: deg(40),
      tip: [0.3, -0.2],
      displacement: orthotropicDisplacement(1, 0.5, plane),
    });
    const material: Material2D = { E: 1, nu: 0, state: 'plane_stress' };
    const rings = ringsOf(interactionIntegral(model, { tip: [0.3, -0.2], angle: deg(40), material, orthotropic: plane }, 4));
    for (const ring of rings.slice(1)) {
      expect(Math.abs(ring.KI - 1)).toBeLessThan(0.01);
      expect(Math.abs(ring.KII - 0.5)).toBeLessThan(0.01);
    }
  });

  it('the isotropic fields on an orthotropic solution miss K by far more than the orthotropic ones (the branch matters)', () => {
    const plane = planeOf('plane_stress', 0);
    const model = seamedGrid({ type: 'CPS8', cells: 10, half: 1, displacement: orthotropicDisplacement(1, 0, plane) });
    const wrong = ringsOf(
      interactionIntegral(model, { tip: [0, 0], angle: 0, material: { E: PLY.E1, nu: PLY.nu12, state: 'plane_stress' } }, 4),
    );
    expect(Math.abs((wrong[2]?.KI ?? 0) - 1)).toBeGreaterThan(0.2);
  });

  it('a symmetric half-model of an aligned material doubles the half-domain integral (K_I = 1, K_II = 0)', () => {
    const plane = planeOf('plane_stress', 0);
    const model = seamedGrid({ type: 'CPS8', cells: 10, half: 1, upperOnly: true, displacement: orthotropicDisplacement(1, 0, plane) });
    const material: Material2D = { E: 1, nu: 0, state: 'plane_stress' };
    const rings = ringsOf(interactionIntegral(model, { tip: [0, 0], angle: 0, material, orthotropic: plane }, 4));
    expect(rings.some((ring) => ring.half)).toBe(true);
    for (const ring of rings.filter((entry) => entry.half)) {
      expect(Math.abs(ring.KI - 1)).toBeLessThan(0.01);
      expect(ring.KII).toBe(0);
    }
  });
});
