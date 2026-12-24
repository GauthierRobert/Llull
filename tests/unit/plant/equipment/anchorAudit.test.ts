/**
 * Anchor bolt check against hand calculations of audit items C-06 (breakout area between cones that do not overlap) and C-14 (uplift relieved by the operating contents).
 * ACI 318M-14 17.2.1.1 / 17.4.2.1: anchors act as a group only below 3 hef; ANc is the area of the cones that really overlap.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { breakoutGroups, groupBreakoutN, type Point } from '@aec/systems/foundations/anchorMath';
import { at, step } from './s3pFixtures';

const FIELD: Point[] = [
  [-10000, -10000],
  [10000, -10000],
  [10000, 10000],
  [-10000, 10000],
];
const pattern = (sx: number, sy: number): Point[] => [
  [-sx / 2, -sy / 2],
  [sx / 2, -sy / 2],
  [sx / 2, sy / 2],
  [-sx / 2, sy / 2],
];
const NB = 10 * Math.sqrt(25) * 200 * Math.sqrt(200);
const anchors = (bolts: readonly Point[]): number => groupBreakoutN(bolts, 200, FIELD, 25) / NB;

describe('concrete breakout of bolts whose cones do not overlap (audit C-06)', () => {
  it('two pairs 1050 mm apart, 450 mm in the pair, hef 200: 3.5 anchors, not the 4 of the enclosing rectangle', () => {
    // each pair: 600 x (450 + 600) = 630,000 mm2 over 9 hef^2 = 360,000 -> 1.75 anchors; the rectangle 1650 x 1050 gives 4.81, capped at 4
    expect(anchors(pattern(1050, 450))).toBeCloseTo(3.5, 9);
    expect(breakoutGroups(pattern(1050, 450), 200, FIELD, 25)).toHaveLength(2);
  });

  it('overlapping cones keep the enclosing rectangle; isolated bolts count one anchor each', () => {
    expect(anchors(pattern(300, 450))).toBeCloseTo((900 * 1050) / 360_000, 9);
    expect(anchors(pattern(2000, 2000))).toBeCloseTo(4, 9);
    expect(anchors([[0, 0]])).toBeCloseTo(1, 9);
  });

  it('concrete between the arms of an L pattern and inside a ring is not counted', () => {
    // L: squares of 600 at (0,0), (500,0), (0,500): 3 x 360,000 - 2 x (100 x 600) - (100 x 100) + (100 x 100) = 960,000 (the rectangle is 1,210,000)
    const ell: Point[] = [
      [0, 0],
      [500, 0],
      [0, 500],
    ];
    expect(anchors(ell)).toBeCloseTo(960_000 / 360_000, 9);
    const ring = Array.from(
      { length: 12 },
      (_unused, k): Point => [1000 * Math.cos((k * Math.PI) / 6), 1000 * Math.sin((k * Math.PI) / 6)],
    );
    expect(anchors(ring)).toBeLessThan(2600 ** 2 / 360_000 - 1);
    expect(breakoutGroups(ring, 200, FIELD, 25)).toHaveLength(1);
  });

  it('each group of overlapping cones is checked against its own tension', () => {
    const doc = founded(8000);
    const result = check(doc, { loads: { momentYKnm: 60, upliftKn: 90, emptyWeightKg: 2000 }, embedmentMm: 200 });
    // sx 1050, sy 450: pair at one side, tension per bolt = (90 - 17.652) / 4 + 60 / (2 x 1.05); ca,min 225 -> psi 0.925; area per pair (300 + 225) x 900
    const tension = 2 * (72.348 / 4 + 60 / 2.1);
    const capacity = (0.7 * 0.925 * ((525 * 900) / 360_000) * NB) / 1000;
    expect(Number(at(result.data, 'utilisation.breakoutTension'))).toBeCloseTo(tension / capacity, 2);
  });
});

function founded(weight: number): CadDocument {
  const doc = step(createEmptyDocument(), 'add_equipment', { name: 'Drum', mark: 'V-1', location: [0, 0], size: [1200, 600, 800], weight });
  return step(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'block', edgeMm: 150, heightMm: 600, boltInsetMm: 75 });
}
const check = (doc: CadDocument, params: Record<string, unknown>): CommandResult =>
  execute(doc, 'check_anchor_bolts', {
    equipment: 'V-1',
    embedmentMm: 200,
    concreteStrengthMpa: 25,
    bolt: { diameterMm: 24, ultimateStrengthMpa: 400 },
    ...params,
  });
const tension = (result: CommandResult): number =>
  Math.max(...(at(result.data, 'bolts') as Array<{ tensionKn: number }>).map((bolt) => bolt.tensionKn));

describe('uplift with the equipment empty (audit C-14)', () => {
  it('8000 kg operating, 2000 kg empty, 90 kN uplift on 4 bolts: 18.09 kN per bolt, not 4.85', () => {
    // (90 - 0.9 x 2.0 x 9.80665) / 4 = 18.087; with the contents (90 - 0.9 x 8.0 x 9.80665) / 4 = 4.848
    const result = check(founded(8000), { loads: { upliftKn: 90, emptyWeightKg: 2000 } });
    expect(tension(result)).toBeCloseTo(18.087, 3);
    expect(at(result.data, 'weights.reliefKg')).toBe(2000);
    expect(at(result.data, 'weights.reliefSource')).toBe('given');
  });

  it('without an empty weight nothing is credited, and the answer says so', () => {
    const result = check(founded(8000), { loads: { upliftKn: 90 } });
    expect(tension(result)).toBeCloseTo(22.5, 6);
    expect(at(result.data, 'weights.reliefSource')).toBe('none');
    expect(result.summary).toContain('empty weight');
  });

  it('a parametric vessel uses its own empty weight', () => {
    let doc = step(createEmptyDocument(), 'add_storage_tank', {
      tag: 'V-1',
      location: [0, 0],
      diameter: 6000,
      shellHeight: 6000,
      courses: [2000, 2000, 2000],
      courseThicknesses: [8, 6, 6],
      roof: { type: 'flat' },
      design: { specificGravity: 1, designLiquidLevel: 5500, material: 'A36M', corrosionAllowance: 1 },
    });
    const boltHoles = pattern(4200, 4200);
    doc = step(doc, 'add_equipment_port', {
      equipment: 'V-1',
      mark: 'F1',
      discipline: 'foundation',
      location: { position: [0, 0, 0], direction: [0, 0, -1] },
      boltHoles,
    });
    doc = step(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'octagon', edgeMm: 300, heightMm: 600 });
    const empty = Number(at(execute(doc, 'equipment_weights', { equipment: 'V-1' }).data, 'body.emptyKg'));
    const result = check(doc, { loads: { upliftKn: 200 } });
    expect(empty).toBeGreaterThan(1000);
    expect(tension(result)).toBeCloseTo((200 - (0.9 * empty * 9.80665) / 1000) / 4, 2);
    expect(at(result.data, 'weights.reliefSource')).toBe('equipment_weights');
  });

  it('refuses an empty weight above the operating weight', () => {
    expect(check(founded(8000), { loads: { emptyWeightKg: 9000 } }).error?.code).toBe('EQF_PARAM_INVALID');
  });
});
