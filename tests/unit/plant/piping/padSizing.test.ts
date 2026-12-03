/**
 * size_reinforcing_pad (S3P-M11, FR-S3P-21): ASME B31.3 304.3.3 area replacement, hand calculation. Header and branch DN150 (OD 168.3, nominal wall 7.11), P 7 MPa, S 138 MPa,
 * E = W = 1, Y 0.4, c 1.5 mm, mill tolerance 12.5 %: t = 7 x 168.3 / (2 (138 + 2.8)) = 4.1836 mm; T = 7.11 x 0.875 = 6.2213 mm; d1 = 168.3 - 2 (6.2213 - 1.5) = 158.857 mm;
 * A1 = 4.1836 x 158.857 = 664.60 mm2; A2 = 158.857 x (6.2213 - 4.1836 - 1.5) = 85.41; L4 = 11.803, A3 = 2 x 11.803 x 0.5377 = 12.69; pad of T_r = 6.2213: D_p = 168.3 + (664.60 - 85.41 - 12.69) / 6.2213 = 259.36 mm (zone 2 d2 = 317.7 mm).
 */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import { designPad } from '@aec/plant/piping/padSizing';
import { data, expectRefusal, ok } from '../../../helpers/commandAssertions';

const BASE = {
  headerOdMm: 168.3,
  headerWallMm: 7.11,
  branchOdMm: 168.3,
  branchWallMm: 7.11,
  pressureMPa: 7,
  allowableStressMPa: 138,
  jointEfficiency: 1,
  weldStrengthReduction: 1,
  y: 0.4,
  allowanceMm: 1.5,
  millTolerance: 0.125,
};

describe('size_reinforcing_pad (B31.3 304.3.3 closed form)', () => {
  it('sizes the pad of the hand calculation: A1 664.60, A2 85.41, A3 12.69, pad OD 259.36 x 6.2213', () => {
    const design = designPad(BASE);
    expect(design.requiredHeaderMm).toBeCloseTo(4.18359, 4);
    expect(design.minHeaderMm).toBeCloseTo(6.22125, 5);
    expect(design.d1Mm).toBeCloseTo(158.8575, 3);
    expect(design.a1Mm2).toBeCloseTo(664.595, 2);
    expect(design.a2Mm2).toBeCloseTo(85.411, 2);
    expect(design.a3Mm2).toBeCloseTo(12.692, 2);
    expect(design.l4Mm).toBeCloseTo(11.8031, 3);
    expect(design).toMatchObject({ padNeeded: true, problem: null });
    expect(design.padOutsideDiameterMm).toBeCloseTo(259.358, 2);
    expect(design.a4Mm2 + design.a2Mm2 + design.a3Mm2).toBeCloseTo(design.a1Mm2, 6);
  });

  it('needs no pad at low pressure (the header excess alone replaces the area), and says why none is possible for a wall under the pressure design or a pad outside the zone', () => {
    const low = designPad({ ...BASE, pressureMPa: 1, headerOdMm: 323.9, headerWallMm: 9.53, branchOdMm: 114.3, branchWallMm: 6.02 });
    expect(low.padNeeded).toBe(false);
    expect(low.a2Mm2).toBeGreaterThan(low.a1Mm2);
    expect(low.padOutsideDiameterMm).toBeNull();
    expect(designPad({ ...BASE, pressureMPa: 30 }).problem).toContain('thinner than the pressure design');
    const thin = designPad({ ...BASE, padThicknessMm: 1.2 });
    expect(thin.problem).toContain('outside the reinforcement zone');
    expect(designPad({ ...BASE, headerWallMm: 1.2, allowanceMm: 1.5 }).problem).toContain('nothing after the allowance');
  });

  it('reduces A3 and A4 by the stress ratio of a lower branch / pad allowable: Sp 100 of 138 -> pad OD 168.3 + 566.49 / (6.22125 x 100 / 138) = 293.97', () => {
    const base = designPad(BASE);
    expect([base.branchStressRatio, base.padStressRatio, base.warnings]).toEqual([1, 1, []]);
    const weaker = designPad({ ...BASE, padAllowableStressMPa: 100 });
    expect(weaker.padStressRatio).toBeCloseTo(100 / 138, 12);
    expect(weaker.padOutsideDiameterMm).toBeCloseTo(168.3 + (base.a1Mm2 - base.a2Mm2 - base.a3Mm2) / (6.22125 * (100 / 138)), 6);
    expect(weaker.a2Mm2 + weaker.a3Mm2 + weaker.a4Mm2).toBeCloseTo(weaker.a1Mm2, 6);
    const branch = designPad({ ...BASE, branchAllowableStressMPa: 125 });
    expect(branch.branchStressRatio).toBeCloseTo(125 / 138, 12);
    expect(branch.requiredBranchMm).toBeCloseTo((7 * 168.3) / (2 * (125 + 0.4 * 7)), 9);
    expect(branch.a3Mm2).toBeLessThan(base.a3Mm2);
    expect(designPad({ ...BASE, padAllowableStressMPa: 300 }).padStressRatio).toBe(1);
  });

  it('flags a wall with t >= D / 6 (304.1.2(b))', () => {
    const thick = designPad({ ...BASE, pressureMPa: 60 });
    expect(thick.warnings.length).toBe(2);
    expect(thick.warnings[0]).toContain('D / 6');
  });

  it('the command lists the allowables it assumed and takes the new parameters', () => {
    const doc = createEmptyDocument();
    const defaulted = ok(doc, 'size_reinforcing_pad', BASE).data as { assumed: string[]; warnings: string[] };
    expect(defaulted.assumed).toHaveLength(2);
    const given = ok(doc, 'size_reinforcing_pad', { ...BASE, branchAllowableStressMPa: 130, padAllowableStressMPa: 138 }).data as {
      assumed: string[];
    };
    expect(given.assumed).toEqual([]);
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, padAllowableStressMPa: -1 }, 'CMD_INVALID_PARAMS');
  });

  it('is the command: a query that returns the design and judges a spec pad row', () => {
    const doc = createEmptyDocument();
    const result = ok(doc, 'size_reinforcing_pad', { ...BASE, specPadOutsideDiameterMm: 270 });
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    const body = result.data as { padOutsideDiameterMm: number; specPadAdequate: boolean; reviewRequired: boolean; method: string };
    expect(body.padOutsideDiameterMm).toBeCloseTo(259.36, 1);
    expect(body.specPadAdequate).toBe(true);
    expect(body.reviewRequired).toBe(true);
    expect(
      data<{ specPadAdequate: boolean }>(doc, 'size_reinforcing_pad', { ...BASE, specPadOutsideDiameterMm: 250 }).specPadAdequate,
    ).toBe(false);
    expect(data<{ specPadAdequate: null }>(doc, 'size_reinforcing_pad', BASE).specPadAdequate).toBeNull();
    expect(result.summary).toContain('pad of 259.4');
  });

  it('refuses a branch larger than its header and hostile numbers, the document unchanged', () => {
    const doc = createEmptyDocument();
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, branchOdMm: 200 }, 'RTE_PAD_INVALID', 'branchOdMm');
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, headerOdMm: -1 }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, jointEfficiency: 0 }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, y: 2 }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'size_reinforcing_pad', { ...BASE, pressureMPa: Number.NaN }, 'CMD_INVALID_PARAMS');
    const { pressureMPa, ...missing } = BASE;
    void pressureMPa;
    expectRefusal(doc, 'size_reinforcing_pad', missing, 'CMD_INVALID_PARAMS');
  });
});
