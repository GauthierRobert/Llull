/** Gap 12 S3P-M4, VC-S3P-01 / 02 and VC-HVC-02 / 12: cross-sections, friction (Altshul-Tsal vs Colebrook), duct gradient and air at altitude against the closed forms. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { airProperties, pressureAtAltitudeKPa, STANDARD_AIR } from '@aec/systems/hvac/flow/air';
import { ductFlow } from '@aec/systems/hvac/flow/ductFlow';
import {
  aspectRatio,
  equivalentDiameter,
  hydraulicDiameter,
  largestDimension,
  sectionArea,
  sectionLabel,
  sectionPerimeter,
  sectionSize,
} from '@aec/systems/hvac/flow/section';
import { altshulTsal, colebrook } from '@aec/systems/shared/friction';
import { pow } from '@lib/pow';

const S3P = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as { hvac: Record<string, Record<string, Record<string, number>>> };
const HVC = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/systems/01-hvac/validation/data/expected_closed_forms.json'), 'utf8'),
) as Record<string, Record<string, number>>;

describe('cross-sections (VC-S3P-01)', () => {
  const vc = S3P.hvac['VC-S3P-01'] as Record<string, Record<string, number>>;
  it('rectangle: Huebscher equivalent and hydraulic diameters', () => {
    const rect = { shape: 'rect', widthMm: 600, depthMm: 300 } as const;
    expect(Math.abs(equivalentDiameter(rect) - (vc['rect600x300']?.['equivalentDiameterMm'] as number))).toBeLessThan(1e-3);
    expect(hydraulicDiameter(rect)).toBeCloseTo(vc['rect600x300']?.['hydraulicDiameterMm'] as number, 9);
    expect(
      Math.abs(
        equivalentDiameter({ shape: 'rect', widthMm: 1000, depthMm: 250 }) - (vc['rect1000x250']?.['equivalentDiameterMm'] as number),
      ),
    ).toBeLessThan(1e-3);
    expect(aspectRatio(rect)).toBe(2);
    expect(sectionLabel(rect)).toBe('600x300');
  });

  it('flat oval: Heyt-Diaz area, perimeter and equivalent diameter', () => {
    const oval = { shape: 'flat_oval', majorMm: 600, minorMm: 250 } as const;
    const expected = vc['flatOval600x250'] as Record<string, number>;
    expect(Math.abs(sectionArea(oval) - (expected['areaMm2'] as number))).toBeLessThan(1e-3);
    expect(Math.abs(sectionPerimeter(oval) - (expected['perimeterMm'] as number))).toBeLessThan(1e-3);
    expect(Math.abs(equivalentDiameter(oval) - (expected['equivalentDiameterMm'] as number))).toBeLessThan(1e-3);
    expect(sectionSize(oval)).toEqual([600, 250]);
    expect(largestDimension(oval)).toBe(600);
    expect(sectionLabel(oval)).toBe('600x250 FO');
  });

  it('round: equivalent = hydraulic = diameter', () => {
    const round = { shape: 'round', diameterMm: 400 } as const;
    expect(equivalentDiameter(round)).toBe(400);
    expect(hydraulicDiameter(round)).toBeCloseTo(400, 9);
    expect(aspectRatio(round)).toBe(1);
    expect(sectionLabel(round)).toBe('Ø400');
  });
});

describe('friction and gradient (VC-S3P-02, VC-HVC-02)', () => {
  const vc = S3P.hvac['VC-S3P-02'] as Record<string, Record<string, number>>;
  const cases = [
    ['round400_q1', 1.0, { shape: 'round', diameterMm: 400 }],
    ['rect600x300_q09', 0.9, { shape: 'rect', widthMm: 600, depthMm: 300 }],
  ] as const;
  it.each(cases)('%s: velocity, pv, Re, Altshul-Tsal and gradient within 1e-4 relative', (key, flow, section) => {
    const expected = vc[key] as Record<string, number>;
    const state = ductFlow(flow, section, STANDARD_AIR, 0.09);
    const rel = (actual: number, value: number): number => Math.abs(actual / value - 1);
    expect(rel(state.velocityMs, expected['velocityMs'] as number)).toBeLessThan(1e-4);
    expect(rel(state.velocityPressurePa, expected['velocityPressurePa'] as number)).toBeLessThan(1e-4);
    expect(rel(state.reynolds, expected['reynolds'] as number)).toBeLessThan(1e-4);
    expect(rel(state.friction, expected['frictionAltshulTsal'] as number)).toBeLessThan(1e-4);
    expect(rel(state.gradientPaPerM, expected['pressureGradientPaPerM'] as number)).toBeLessThan(1e-4);
    const reference = colebrook(0.09e-3, hydraulicDiameter(section) * 1e-3, state.reynolds);
    expect(rel(reference, expected['frictionColebrook'] as number)).toBeLessThan(1e-4);
    expect(Math.abs(state.friction / reference - 1)).toBeLessThanOrEqual((HVC['VC-HVC-02']?.['limit'] as number) + 1e-12);
  });

  it('Altshul-Tsal switches to 0.85 f + 0.0028 below 0.018, and a zero flow has no gradient', () => {
    const smooth = 0.11 * pow(68 / 1e7, 0.25);
    expect(altshulTsal(0, 1, 1e7)).toBeCloseTo(0.85 * smooth + 0.0028, 12);
    expect(ductFlow(0, { shape: 'round', diameterMm: 400 }, STANDARD_AIR, 0.09)).toEqual({
      velocityMs: 0,
      velocityPressurePa: 0,
      reynolds: 0,
      friction: 0,
      gradientPaPerM: 0,
    });
  });
});

describe('air state (VC-HVC-12)', () => {
  const vc = HVC['VC-HVC-12'] as Record<string, number>;
  it('standard air without temperature or altitude', () => {
    expect(airProperties({})).toBe(STANDARD_AIR);
  });
  it('1500 m: barometric pressure and density', () => {
    expect(pressureAtAltitudeKPa(vc['altitudeM'] as number)).toBeCloseTo(vc['pressureKpa'] as number, 3);
    const air = airProperties({ altitudeM: vc['altitudeM'] as number });
    expect(air.densityKgM3).toBeCloseTo(vc['rhoKgM3'] as number, 4);
    expect(airProperties({ temperatureC: 20 }).densityKgM3).toBeCloseTo(vc['seaLevelRho'] as number, 4);
    expect(air.kinematicViscosityM2s).toBeGreaterThan(STANDARD_AIR.kinematicViscosityM2s);
  });
  it('warmer air is thinner and more viscous (Sutherland)', () => {
    const hot = airProperties({ temperatureC: 60 });
    expect(hot.densityKgM3).toBeLessThan(1.2);
    expect(hot.kinematicViscosityM2s * hot.densityKgM3).toBeGreaterThan(STANDARD_AIR.kinematicViscosityM2s * STANDARD_AIR.densityKgM3);
  });
});
