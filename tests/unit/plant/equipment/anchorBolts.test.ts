/** S3P-EQP-06: check_anchor_bolts closed forms (ACI 318M-14 ch. 17 cast-in headed bolts, ISO 898-1 stress area) and base plate / leg sizing. */
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { pow } from '@lib/pow';
import { basePlateOf, stressAreaMm2 } from '@aec/systems/foundations/anchorMath';
import { foundedPumpDoc, pumpDoc, step, at } from './s3pFixtures';

const check = (doc: ReturnType<typeof pumpDoc>, params: Record<string, unknown>): CommandResult =>
  execute(doc, 'check_anchor_bolts', {
    equipment: 'P-101',
    embedmentMm: 200,
    concreteStrengthMpa: 25,
    bolt: { diameterMm: 16, ultimateStrengthMpa: 800 },
    ...params,
  });

describe('check_anchor_bolts', () => {
  it('stress area and capacities follow the closed forms; demand per bolt from the moment and the dead load', () => {
    const as16 = (Math.PI / 4) * (16 - 0.9382 * 2) ** 2;
    expect(stressAreaMm2(16, undefined)).toBeCloseTo(as16, 9);
    const result = check(foundedPumpDoc(), { loads: { momentXKnm: 10, emptyWeightKg: 650 } });
    expect(result.rejected).toBeUndefined();
    const weightN = 0.9 * 650 * 9.80665;
    const expectedTension = (10e6 * 225) / (4 * 225 * 225) - weightN / 4;
    expect(Math.max(...(at(result.data, 'bolts') as Array<{ tensionKn: number }>).map((bolt) => bolt.tensionKn))).toBeCloseTo(
      expectedTension / 1000,
      3,
    );
    expect(Number(at(result.data, 'capacities.steelTensionKn'))).toBeCloseTo((0.75 * as16 * 800) / 1000, 3);
    expect(Number(at(result.data, 'capacities.steelShearKn'))).toBeCloseTo((0.65 * 0.6 * as16 * 800) / 1000, 3);
    const nb = 10 * Math.sqrt(25) * pow(200, 1.5);
    expect(Number(at(result.data, 'capacities.basicBreakoutKn'))).toBeCloseTo(nb / 1000, 2);
    // the moment about X tensions the two bolts at y = +225: 1050 mm apart (over 3 hef) they are two groups, each cone clipped to (300 + 225)^2 at its corner = 0.765625 of 600 x 600; psi_ed,N = 0.7 + 0.3 x 225 / 300 = 0.925
    expect(Number(at(result.data, 'capacities.breakoutTensionGroupKn'))).toBeCloseTo((0.7 * 2 * 0.765625 * 0.925 * nb) / 1000, 2);
    expect(at(result.data, 'status')).toBe('pass_with_review');
    expect(at(result.data, 'unverified')).toBe(true);
    expect(at(result.data, 'reviewRequired')).toBe(true);
    expect(String(at(result.data, 'source'))).toContain('ACI 318M-14');
  });

  it('a small bolt under a large overturning moment fails in tension and in the interaction with shear', () => {
    const result = check(foundedPumpDoc(), {
      bolt: { diameterMm: 12, ultimateStrengthMpa: 800 },
      loads: { momentXKnm: 100, horizontalKn: 400 },
    });
    const codes = (at(result.data, 'findings') as Array<{ code: string }>).map((finding) => finding.code);
    expect(codes).toContain('EQF_ANCHOR_TENSION');
    expect(codes).toContain('EQF_ANCHOR_SHEAR');
    expect(codes).toContain('EQF_ANCHOR_INTERACTION');
    expect(at(result.data, 'status')).toBe('fail');
    expect(result.summary).toContain('EQF_ANCHOR_TENSION');
  });

  it('pull-out is checked only with a head bearing area; shear breakout reads the nearest concrete edge', () => {
    const none = check(foundedPumpDoc(), { loads: { horizontalKn: 10 } });
    expect(at(none.data, 'capacities.pulloutKn')).toBeNull();
    const headed = check(foundedPumpDoc(), {
      bolt: { diameterMm: 16, ultimateStrengthMpa: 800, headBearingAreaMm2: 300 },
      loads: { momentXKnm: 10 },
    });
    expect(Number(at(headed.data, 'capacities.pulloutKn'))).toBeCloseTo((0.7 * 8 * 300 * 25) / 1000, 3);
    // bolts at x = 525 in a 1500 wide block: c1 = 750 - 525 = 225 (the y edge: 450 - 225 = 225)
    const vb = 0.6 * pow(Math.min(200, 128) / 16, 0.2) * Math.sqrt(16) * Math.sqrt(25) * pow(225, 1.5);
    // c1 = ca2 = 225: AVc / AVco = (225 + 337.5) x 337.5 / (4.5 x 225^2) = 0.8333, psi_ed,V = 0.7 + 0.3 x 225 / 337.5 = 0.9
    expect(Number(at(none.data, 'capacities.breakoutShearKn'))).toBeCloseTo(
      (((0.7 * vb * (562.5 * 337.5)) / (4.5 * 225 * 225)) * 0.9) / 1000,
      2,
    );
  });

  it('refuses an unknown equipment, equipment without a foundation and a diameter without a known pitch', () => {
    expect(check(foundedPumpDoc(), { equipment: 'NOPE' }).error?.code).toBe('EQF_EQUIPMENT_UNKNOWN');
    const bare = check(pumpDoc(), {});
    expect(bare.error?.code).toBe('EQF_NO_FOUNDATION');
    expect(bare.document).toBeDefined();
    const odd = check(foundedPumpDoc(), { bolt: { diameterMm: 17, ultimateStrengthMpa: 800 } });
    expect(odd.error?.code).toBe('EQF_PARAM_INVALID');
    const given = check(foundedPumpDoc(), { bolt: { diameterMm: 17, ultimateStrengthMpa: 800, threadPitchMm: 2 } });
    expect(given.rejected).toBeUndefined();
  });

  it('is a pure query', () => {
    const doc = foundedPumpDoc();
    const before = JSON.stringify(doc);
    const result = check(doc, { loads: { momentXKnm: 1 } });
    expect(result.document).toBe(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('base plate and leg sizing', () => {
  it('closed form: side from phi 0.65 x 0.85 fc rounded up to 10 mm, cantilever thickness from Fy', () => {
    const plate = basePlateOf(200_000, 80, 25, 250);
    const side = Math.ceil(Math.sqrt(200_000 / (0.65 * 0.85 * 25)) / 10) * 10;
    expect(plate.sideMm).toBe(side);
    const bearing = 200_000 / (side * side);
    const cantilever = (side - 0.8 * 80) / 2;
    expect(plate.thicknessMm).toBeCloseTo(Math.ceil(cantilever * Math.sqrt((2 * bearing) / (0.9 * 250)) * 10) / 10, 9);
  });

  it('a vessel on legs gets one plate per leg and the leg width for the allowable stress', () => {
    let doc = step(createEmptyDocument(), 'add_vessel', {
      tag: 'V-1',
      location: [0, 0],
      orientation: 'vertical',
      insideDiameter: 1000,
      tangentLength: 2000,
      heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
      shellThickness: 10,
      support: { type: 'legs', count: 4, height: 600, pitchDiameter: 1200, legWidth: 80 },
    });
    doc = step(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'block', edgeMm: 150, heightMm: 500 });
    const result = execute(doc, 'check_anchor_bolts', {
      equipment: 'V-1',
      embedmentMm: 250,
      concreteStrengthMpa: 25,
      bolt: { diameterMm: 20, ultimateStrengthMpa: 800 },
      plate: { yieldMpa: 250, legAllowableMpa: 100 },
    });
    expect(result.rejected).toBeUndefined();
    const plates = at(result.data, 'basePlates') as Array<{
      leg: number;
      sideMm: number;
      thicknessMm: number;
      loadKn: number;
      requiredLegWidthMm: number;
      bearingMpa: number;
    }>;
    expect(plates).toHaveLength(4);
    const weightKn = ((doc.building?.elements['equipment-1'] as { weight: number }).weight * 9.80665) / 1000;
    expect(plates[0]?.loadKn).toBeCloseTo((1.4 * weightKn) / 4, 2);
    expect(plates[0]?.sideMm).toBeGreaterThanOrEqual(130);
    expect((plates[0]?.sideMm ?? 1) % 10).toBe(0);
    expect(plates[0]?.bearingMpa).toBeLessThanOrEqual(0.65 * 0.85 * 25 + 1e-6);
    expect(plates[0]?.requiredLegWidthMm).toBe(Math.ceil(Math.sqrt((((1.4 * weightKn) / 4) * 1000) / 100)));
    const noPlate = execute(doc, 'check_anchor_bolts', {
      equipment: 'V-1',
      embedmentMm: 250,
      concreteStrengthMpa: 25,
      bolt: { diameterMm: 20, ultimateStrengthMpa: 800 },
    });
    expect(at(noPlate.data, 'basePlates')).toEqual([]);
  });
});
