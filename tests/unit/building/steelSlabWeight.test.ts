/**
 * Own weight of floor slabs in the steel load path (audit C-04). Reference by hand, two IPE400 of 6 m under the long edges of a 6 x 3 m concrete slab of 150 mm: each beam carries 1.5 m of floor, so
 * g = 66.3 x 9.80665 / 1000 + 1.5 (0.5 + 25 x 0.15), q = 1.5 x 5 and MEd = (1.35 g + 1.5 q) L^2 / 8.
 */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { findProfile, sectionProperties } from '@aec/steel/profiles';
import { G, beam, check, column, rowOf, step, twoLevels } from './steelFixtures';
import { apply, data } from '../../helpers/commandAssertions';
import { xy } from '../../helpers/xy';

const IPE400 = ((findProfile('IPE400')?.massPerMetre ?? 0) * G) / 1000;

function floor(slab: Record<string, unknown>): CadDocument {
  let doc = twoLevels();
  for (const y of [0, 3000]) {
    for (const x of [0, 6000]) doc = column(doc, x, y);
    doc = beam(doc, [0, y], [6000, y], 'IPE400', 400);
  }
  return step(doc, 'add_slab', { levelId: 'level-2', boundary: xy(0, 0, 6000, 0, 6000, 3000, 0, 3000), ...slab });
}
const moment = (slabKnM2: number, dead = 0.5): number => ((1.35 * (IPE400 + 1.5 * (dead + slabKnM2)) + 1.5 * 1.5 * 5) * 36) / 8;
type Floors = { loads: { floors: Array<{ deadKn: number; selfWeightKnM2: number }>; slabSelfWeight: boolean; assumptions: string[] } };

describe('own weight of a floor slab in check_steel_members (audit C-04)', () => {
  it('a 150 mm concrete slab adds 3.75 kN/m2: MEd, deflection and floor load include it, and the output says so', () => {
    const doc = floor({ thickness: 150 });
    const result = check(doc);
    const row = rowOf(result, 'SB1');
    expect(row.forces['MEd']).toBeCloseTo(moment(3.75), 1);
    const service = IPE400 + 1.5 * (0.5 + 3.75 + 5);
    const profile = findProfile('IPE400');
    if (!profile) throw new Error('IPE400');
    const deflection = (5 * service * 6000 ** 4) / (384 * 210000 * sectionProperties(profile).inertia);
    expect(Math.abs((row.forces['deflection'] as number) / deflection - 1)).toBeLessThan(5e-3);
    const { loads } = result as unknown as Floors;
    expect(loads.floors[0]?.selfWeightKnM2).toBeCloseTo(3.75, 9);
    expect(loads.floors[0]?.deadKn).toBeCloseTo(18 * 4.25, 6);
    expect(loads.slabSelfWeight).toBe(true);
    expect(loads.assumptions.join(' ')).toContain('own weight');
    expect(execute(doc, 'check_steel_members', {}).summary).toContain('slab own weight up to 3.75 kN/m²');
  });

  it('slabSelfWeight false leaves it out (floorDeadLoad then contains it) and the summary says so', () => {
    const doc = floor({ thickness: 150 });
    expect(rowOf(check(doc, { slabSelfWeight: false, floorDeadLoad: 4.25 }), 'SB1').forces['MEd']).toBeCloseTo(moment(3.75), 1);
    expect(execute(doc, 'check_steel_members', { slabSelfWeight: false }).summary).toContain('slab own weight NOT included');
  });

  it('adds the layers of a build-up; a layer without a known density is named in a warning', () => {
    const result = check(
      floor({
        layers: [
          { material: 'cement screed', thickness: 50, function: 'screed' },
          { material: 'EPS 100', thickness: 80, function: 'insulation' },
          { material: 'C30/37', thickness: 200, function: 'structure' },
        ],
      }),
    );
    expect((result as unknown as Floors).loads.floors[0]?.selfWeightKnM2).toBeCloseTo(23 * 0.05 + 25 * 0.2, 9);
    expect(result.warnings.filter((text) => text.includes("'EPS 100'") && text.includes('own weight'))).toHaveLength(1);
  });

  it('a document material with a density gives its own value; steel plate is 78.5 kN/m3; a grating is floorDeadLoad', () => {
    const timber = apply(floor({ thickness: 100, material: 'CLT' }), 'create_material', {
      name: 'CLT',
      density: 480,
      densityUnit: 'kg/m^3',
    });
    const weight = (doc: CadDocument): number | undefined => (check(doc) as unknown as Floors).loads.floors[0]?.selfWeightKnM2;
    expect(weight(timber)).toBeCloseTo((480 * G * 0.1) / 1000, 9);
    expect(weight(floor({ thickness: 10, material: 'steel' }))).toBeCloseTo(0.785, 9);
    const grating = check(floor({ thickness: 30, material: 'grating' }));
    expect((grating as unknown as Floors).loads.floors[0]?.selfWeightKnM2).toBe(0);
    expect(grating.warnings.filter((text) => text.includes('own weight'))).toEqual([]);
  });

  it('a roof slab on steel beams is not loaded, and is named in a warning', () => {
    const warnings = check(floor({ thickness: 150, role: 'roof' })).warnings;
    expect(warnings.filter((text) => text.includes('roof slab') && text.includes('not loaded'))).toHaveLength(1);
  });

  it('the footing take-down and the exported analysis model carry it too', () => {
    const doc = floor({ thickness: 150 });
    const text = (params: Record<string, unknown>): string => data<{ text: string }>(doc, 'export_analysis_model', params).text;
    expect(text({})).not.toBe(text({ slabSelfWeight: false }));
    expect(text({})).toBe(text({ slabSelfWeight: false, floorDeadLoad: 4.25 }));
    const unknown = floor({ thickness: 150, material: 'mystery' });
    expect(data<{ warnings: string[] }>(unknown, 'export_analysis_model', {}).warnings.join()).toContain("'mystery' is not included");
    const footed = apply(doc, 'add_footing', { levelId: 'level-1', location: [0, 0], width: 1000, length: 1000, thickness: 400 });
    const service = (params: Record<string, unknown>): number =>
      data<{ footings: Array<{ columns: Array<{ serviceKn: number }> }> }>(footed, 'design_group_footings', { apply: false, ...params })
        .footings[0]?.columns[0]?.serviceKn as number;
    // a corner column takes a quarter of the 18 m2
    expect(service({}) - service({ slabSelfWeight: false })).toBeCloseTo(4.5 * 3.75, 0);
    const other = apply(unknown, 'add_footing', { levelId: 'level-1', location: [0, 0], width: 1000, length: 1000, thickness: 400 });
    expect(data<{ warnings: string[] }>(other, 'design_group_footings', { apply: false }).warnings.join()).toContain("'mystery'");
  });
});
