/**
 * Buckling curves of welded sections (audit C-05; EN 1993-1-1 Table 6.2: welded I tf <= 40 mm curve b about y-y and c about z-z, tf > 40 mm c and d; Tables 6.4 / 6.5: welded I curve c for
 * h/b <= 2, d above; alpha a 0.21, b 0.34, c 0.49, d 0.76). WI1000x400x15x40 in S355, 12 m unrestrained, C1 = 1, by hand from the plate dimensions: Wpl 18,534,000 mm3, Mpl 6579.57 kNm,
 * It 18,101,667 mm4 (sum b t^3 / 3), Iz 4.26925e8 mm4, Iw = Iz (h - tf)^2 / 4 -> Mcr 4208.2 kNm, slenderness 1.2504; curve d with lambda0 0.4, beta 0.75 -> chi 0.43259, Mb,Rd 2846.3 kNm
 * (3282.8 with curve c, which is what the rolled rule gave).
 */

import { describe, expect, it } from 'vitest';
import { findProfile, sectionProperties, type SteelProfile } from '@aec/steel/profiles';
import {
  bucklingReduction,
  criticalMoment,
  lateralTorsionalReduction,
  memberBuckling,
  sectionResistance,
} from '@aec/industrial/steelDesign/steelDesign';
import { bucklingResistance } from '@aec/industrial/bracing/bracingModel';

const profile = (name: string): SteelProfile => {
  const found = findProfile(name);
  if (found === undefined) throw new Error(name);
  return found;
};
const chiLT = (slenderness: number, alpha: number): number => {
  const phi = 0.5 * (1 + alpha * (slenderness - 0.4) + 0.75 * slenderness ** 2);
  return Math.min(1, 1 / slenderness ** 2, 1 / (phi + Math.sqrt(phi ** 2 - 0.75 * slenderness ** 2)));
};
const E = 210000;

describe('welded I sections (audit C-05)', () => {
  const welded = profile('WI1000x400x15x40');
  const moment = sectionResistance(welded, 355).moment;

  it('lateral-torsional buckling over 12 m uses curve d for h/b > 2, c up to 2', () => {
    expect(moment / 1e6).toBeCloseTo(6579.57, 1);
    const slenderness = Math.sqrt(moment / criticalMoment(welded, 12000));
    expect(lateralTorsionalReduction(welded, 355, 12000)).toBeCloseTo(chiLT(slenderness, 0.76), 12);
    expect((lateralTorsionalReduction(welded, 355, 12000) * moment) / 1e6).toBeCloseTo(2846.25, 1);
    expect(chiLT(slenderness, 0.76) / chiLT(slenderness, 0.49)).toBeCloseTo(0.867, 2); // the audit reads 3279 / 3807 = 0.861
    const wide = profile('WI600x300x12x25');
    const lambda = Math.sqrt(sectionResistance(wide, 355).moment / criticalMoment(wide, 8000));
    expect(lateralTorsionalReduction(wide, 355, 8000)).toBeCloseTo(chiLT(lambda, 0.49), 12);
  });

  it('flexural buckling uses b / c up to 40 mm flanges and c / d above, whatever h/b', () => {
    const check = (name: string, major: number, minor: number): void => {
      const section = profile(name);
      const [h, b, tw, tf] = [section.h, section.b, section.tw, section.tf];
      const area = 2 * b * tf + (h - 2 * tf) * tw;
      const inertiaY = (b * h ** 3 - (b - tw) * (h - 2 * tf) ** 3) / 12;
      const inertiaZ = (2 * tf * b ** 3 + (h - 2 * tf) * tw ** 3) / 12;
      const lambda = (inertia: number): number => Math.sqrt((area * 355) / ((Math.PI ** 2 * E * inertia) / 6000 ** 2));
      const result = memberBuckling(section, 355, 1e6, 0, { major: 6000, minor: 6000 });
      expect(result.chiMajor).toBeCloseTo(bucklingReduction(lambda(inertiaY), major), 9);
      expect(result.chiMinor).toBeCloseTo(bucklingReduction(lambda(inertiaZ), minor), 9);
      expect(bucklingResistance(section, 355, 6000)).toBeCloseTo(bucklingReduction(lambda(inertiaZ), minor) * area * 355, 0);
    };
    check('WI1000x400x15x40', 0.34, 0.49);
    check('WI300x300x12x20', 0.34, 0.49);
    check('WI600x400x20x50', 0.49, 0.76);
  });

  it('a fabricated can is a cold-formed hollow section: curve c', () => {
    const can = profile('CAN500x8');
    const result = memberBuckling(can, 355, 1e5, 0, { major: 8000, minor: 8000 });
    // the checks use the faceted outline of the tube: within 2 % of the exact annulus
    const { area, minorInertia } = sectionProperties(can);
    expect(area / can.area).toBeGreaterThan(0.98);
    expect(minorInertia / ((Math.PI / 64) * (500 ** 4 - 484 ** 4))).toBeGreaterThan(0.96);
    const lambda = Math.sqrt((area * 355) / ((Math.PI ** 2 * E * minorInertia) / 8000 ** 2));
    expect(result.chiMinor).toBeCloseTo(bucklingReduction(lambda, 0.49), 9);
    expect(bucklingResistance(can, 355, 8000) / (area * 355)).toBeCloseTo(bucklingReduction(lambda, 0.49), 9);
  });

  it('rolled sections keep their curves', () => {
    const ipe = profile('IPE300');
    const lambda = Math.sqrt(sectionResistance(ipe, 355).moment / criticalMoment(ipe, 6000));
    expect(lateralTorsionalReduction(ipe, 355, 6000)).toBeCloseTo(chiLT(lambda, 0.34), 12);
  });
});
