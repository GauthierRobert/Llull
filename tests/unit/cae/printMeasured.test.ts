/**
 * 14 FLL-M3 leftovers: measured shear / Poisson coupons (record_print_coupon shear / poisson, set_print_idealization measured) and remove_print_coupon.
 * Oracles: a measured G13 / nu is the constant of the deck (no scaling), G12 and an unmeasured nu keep their derived value; a coupon a printed part depends on is never removed;
 * a replaced measured coupon changes the input hash (results go stale).
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { analysisInputHash } from '@cae/hash/inputHash';
import { printedProperties } from '@cae/flightLoads/print/properties';
import { printErrors } from '@cae/flightLoads/print/validate';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { X0_NODES, barDocument, barMesh } from './deckFixtures';
import { BAR_PRINT, COUPON_SOURCE, MEASURED, measuredPrintedBar, recordCoupon, withMeasuredCoupons } from './printFixtures';

const bar = barDocument();
const codeOf = (result: ReturnType<typeof execute>): string | undefined => result.error?.code;
const print = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  analysisId: bar.analysisId,
  entityId: bar.boxId,
  ...BAR_PRINT,
  ...overrides,
});
const printedWith = (doc: CadDocument, overrides: Record<string, unknown> = {}): ReturnType<typeof execute> =>
  execute(doc, 'set_print_idealization', print(overrides));
const G13_SHEAR = { shear: { modulus: { value: 200, unit: 'MPa' } } };
const effectiveOf = (result: ReturnType<typeof execute>): Record<string, number> =>
  (result.data as { effective: Record<string, number> }).effective;
const withCoupons = withMeasuredCoupons(bar.doc);

describe('record_print_coupon with shear and Poisson', () => {
  it('stores the through-build shear modulus in MPa and the Poisson ratio with the coupon', () => {
    expect(withCoupons.analysis?.printCoupons?.['g-g13']?.shear).toEqual({ modulusMpa: 400 });
    expect(withCoupons.analysis?.printCoupons?.['g-nu12']?.poisson).toEqual({ pair: 'xy', value: 0.35 });
    expect(withCoupons.analysis?.printCouponOrder).toEqual(['g-nu12', 'g-nu13', 'g-g13']);
    const gpa = execute(bar.doc, 'record_print_coupon', {
      id: 'c',
      pattern: 'gyroid',
      skinFraction: 0,
      infillDensity: 0.4,
      direction: 'z',
      modulus: { value: 500, unit: 'MPa' },
      shear: { modulus: { value: 0.4, unit: 'GPa' } },
      source: COUPON_SOURCE,
    });
    expect(gpa.document.analysis?.printCoupons?.['c']?.shear?.modulusMpa).toBe(400);
  });

  it('refuses a shear modulus with a bad unit or sign, an out-of-range Poisson ratio and a Poisson ratio on a coupon pulled along z', () => {
    const base = {
      id: 'c',
      pattern: 'gyroid',
      skinFraction: 0,
      infillDensity: 0.4,
      direction: 'xy',
      modulus: { value: 800, unit: 'MPa' },
      source: COUPON_SOURCE,
    };
    const badUnit = execute(bar.doc, 'record_print_coupon', { ...base, shear: { modulus: { value: 5, unit: 'mm' } } });
    expect(codeOf(badUnit)).toBe('FLL_PRINT_PARAM');
    expectNoOp(badUnit, bar.doc);
    expect(codeOf(execute(bar.doc, 'record_print_coupon', { ...base, shear: { modulus: { value: -5, unit: 'MPa' } } }))).toBe(
      'FLL_PRINT_PARAM',
    );
    const range = execute(bar.doc, 'record_print_coupon', { ...base, poisson: { pair: 'xy', value: 1.2 } });
    expect(range.rejected).toBe(true);
    expectNoOp(range, bar.doc);
    const pulledAlongZ = execute(bar.doc, 'record_print_coupon', { ...base, direction: 'z', poisson: { pair: 'xz', value: 0.25 } });
    expect(codeOf(pulledAlongZ)).toBe('FLL_PRINT_PARAM');
    expect(pulledAlongZ.summary).toContain('nu31');
    expectNoOp(pulledAlongZ, bar.doc);
  });
});

describe('replacing a recorded coupon (replace: true)', () => {
  const replaceG13 = (doc: CadDocument): ReturnType<typeof execute> =>
    execute(doc, 'record_print_coupon', {
      id: 'g-g13',
      pattern: 'gyroid',
      skinFraction: 0.5,
      infillDensity: 0.4,
      direction: 'z',
      modulus: { value: 500, unit: 'MPa' },
      ...G13_SHEAR,
      source: COUPON_SOURCE,
      replace: true,
    });

  it('is accepted for a measured coupon, lists the dependent parts in the summary and changes the full input hash', () => {
    const printed = measuredPrintedBar();
    const result = replaceG13(printed);
    expect(result.affected).toEqual(['g-g13']);
    expect(result.summary).toContain(`${bar.analysisId}/${bar.boxId}`);
    expect(result.summary).toContain('stale');
    expect(result.document.analysis?.printCoupons?.['g-g13']?.shear?.modulusMpa).toBe(200);
    expect(analysisInputHash(result.document, bar.analysisId, 'full')).not.toBe(analysisInputHash(printed, bar.analysisId, 'full'));
    expect(analysisInputHash(result.document, bar.analysisId, 'mesh')).toBe(analysisInputHash(printed, bar.analysisId, 'mesh'));
    const effective = effectiveOf(printedWith(result.document, { measured: MEASURED }));
    expect(effective['G_z']).toBe(200);
  });

  it('leaves the hash of an unmeasured printed part and of a coupon nothing names unchanged', () => {
    const printed = measuredPrintedBar();
    const spare = execute(printed, 'record_print_coupon', {
      id: 'spare',
      pattern: 'gyroid',
      skinFraction: 0,
      infillDensity: 0.1,
      direction: 'z',
      modulus: { value: 999, unit: 'MPa' },
      source: COUPON_SOURCE,
      replace: true,
    });
    expect(analysisInputHash(spare.document, bar.analysisId, 'full')).toBe(analysisInputHash(printed, bar.analysisId, 'full'));
    expect(spare.summary).not.toContain('stale');
  });

  it('is refused while a fitted exponent was fitted from the coupon (FLL_PRINT_COUPON_IN_USE)', () => {
    const doc = recordCoupon(recordCoupon(bar.doc, 'xy-20', 0.2, 'xy', 400), 'xy-60', 0.6, 'xy', 1100);
    const fitted = printedWith(doc, { infillExponent: { fitDirection: 'xy' } }).document;
    const result = execute(fitted, 'record_print_coupon', {
      id: 'xy-20',
      pattern: 'gyroid',
      skinFraction: 0,
      infillDensity: 0.2,
      direction: 'xy',
      modulus: { value: 450, unit: 'MPa' },
      source: COUPON_SOURCE,
      replace: true,
    });
    expect(codeOf(result)).toBe('FLL_PRINT_COUPON_IN_USE');
    expect(result.summary).toContain(`${bar.analysisId}/${bar.boxId}`);
    expectNoOp(result, fitted);
  });
});

describe('set_print_idealization with measured coupons', () => {
  it('uses the measured G13 and nu as they are; G12 stays E_xy / (2 (1 + nu12)) and an unmeasured nu keeps the material value', () => {
    const all = printedWith(withCoupons, { measured: MEASURED });
    expect(all.rejected).not.toBe(true);
    const effective = effectiveOf(all);
    expect(effective['nu']).toBe(0.35);
    expect(effective['nu13']).toBe(0.25);
    expect(effective['G_z']).toBe(400);
    expect(effective['G_xy']).toBeCloseTo(effective['E_xy']! / (2 * 1.35), 9);
    expect((all.data as { measured: unknown }).measured).toEqual(MEASURED);
    const partial = effectiveOf(printedWith(withCoupons, { measured: { shearXz: 'g-g13' } }));
    expect(partial['G_z']).toBe(400);
    expect(partial['nu']).toBe(0.3);
    expect(partial['G_xy']).toBeCloseTo(partial['E_xy']! / 2.6, 9);
    const poissonOnly = effectiveOf(printedWith(withCoupons, { measured: { poissonXz: 'g-nu13' } }));
    expect(poissonOnly['G_z']).toBeCloseTo(poissonOnly['E_z']! / (2 * 1.25), 9);
  });

  it('drops exactly the reasons of the measured values and keeps the others', () => {
    const reasons = (measured: Record<string, string> | undefined): string => {
      const result = printedWith(withCoupons, measured === undefined ? {} : { measured });
      return (result.data as { unverifiedReasons: string[] }).unverifiedReasons.join('\n');
    };
    const none = reasons(undefined);
    expect(none).toContain('not coupon-measured: nu12 = 0.3');
    expect(none).toContain('G13 = G23 = E_z');
    const all = reasons(MEASURED);
    expect(all).not.toContain('nu12 = 0.3');
    expect(all).not.toContain('nu13 = nu23 = 0.3');
    expect(all).not.toContain('G13 = G23 = E_z');
    expect(all).toContain('G12 = E_xy / (2 (1 + nu12))');
    expect(all).toContain("shear xz (G13 = G23) = 400 MPa measured on coupon 'g-g13'");
    expect(all).toContain('no sourced law of G or nu');
    expect(all).toContain('skin fraction is a first-order estimate');
  });

  it('writes the measured constants into the engineering-constants card and every reason into the deck header', () => {
    const printed = printedWith(withCoupons, { measured: MEASURED }).document;
    const { constraints } = bar;
    const mesh = barMesh(printed, bar.analysisId, bar.boxId, {
      [`C_${constraints['x0']}`]: X0_NODES,
      [`C_${constraints['nodeA']}`]: [1],
      [`C_${constraints['nodeB']}`]: [3],
    });
    const deck = writeInp(printed, bar.analysisId, mesh);
    if ('code' in deck) throw new Error(`${deck.code}: ${deck.message}`);
    const lines = deck.text.split('\n');
    const at = lines.indexOf('*ELASTIC, TYPE=ENGINEERING CONSTANTS');
    const row = lines[at + 1]!.split(',').map(Number);
    const exy = row[0]!;
    expect(row.slice(3, 6)).toEqual([0.35, 0.25, 0.25]);
    expect(row[6]).toBeCloseTo(exy / 2.7, 6);
    expect(row[7]).toBe(400);
    expect(Number(lines[at + 2])).toBe(400);
    const header = lines.filter((line) => line.startsWith('** UNVERIFIED:')).join('\n');
    expect(header).toContain('skin fraction is a first-order estimate');
    expect(header).toContain('strengths are the solid coupon values');
    expect(header).toContain('measured on coupon');
  });

  it('refuses unknown coupons, a missing measurement, a coupon pulled along z for Poisson, another pattern or density (FLL_PRINT_COUPON_MISMATCH)', () => {
    const grid = recordCoupon(withCoupons, 'g-nu12', 0.4, 'xy', 800, 'grid', 0.5, { replace: true, poisson: { pair: 'xy', value: 0.35 } });
    const lowDensity = recordCoupon(withCoupons, 'g-g13', 0.3, 'z', 500, 'gyroid', 0.5, { replace: true, ...G13_SHEAR });
    const alongZ = recordCoupon(withCoupons, 'g-nu12', 0.4, 'z', 800, 'gyroid', 0.5, { replace: true });
    const cases: [string, CadDocument, Record<string, string>, RegExp][] = [
      ['unknown', withCoupons, { shearXz: 'nope' }, /not recorded/],
      ['wrong slot', withCoupons, { shearXz: 'g-nu12' }, /carries no shear xz/],
      ['no poisson', recordCoupon(withCoupons, 'plain', 0.4, 'xy', 800), { poissonXy: 'plain' }, /carries no Poisson xy/],
      ['other density', lowDensity, { shearXz: 'g-g13' }, /no sourced law of shear or Poisson ratio/],
      ['other pattern', grid, { poissonXy: 'g-nu12' }, /is grid at infill 0.4/],
      ['pulled along z', alongZ, { poissonXy: 'g-nu12' }, /carries no Poisson xy/],
    ];
    for (const [label, source, measured, message] of cases) {
      const result = printedWith(source, { measured });
      expect(codeOf(result), label).toBe('FLL_PRINT_COUPON_MISMATCH');
      expect(result.summary, label).toMatch(message);
      expectNoOp(result, source);
    }
  });

  it('refuses a Poisson coupon whose stored direction is z (hand-edited slice) with the nu31 reason', () => {
    const stored = withCoupons.analysis!.printCoupons!['g-nu12']!;
    const edited: CadDocument = {
      ...withCoupons,
      analysis: {
        ...withCoupons.analysis!,
        printCoupons: { ...withCoupons.analysis!.printCoupons, 'g-nu12': { ...stored, direction: 'z' } },
      },
    };
    const result = printedWith(edited, { measured: { poissonXy: 'g-nu12' } });
    expect(codeOf(result)).toBe('FLL_PRINT_COUPON_MISMATCH');
    expect(result.summary).toContain('nu31');
  });

  it('warns with both skin fractions and the E-factor ratio when the coupon skin differs from the part, and sets reviewRequired; no warning when equal', () => {
    const same = printedWith(withCoupons, { measured: MEASURED });
    expect((same.data as { warnings: string[]; reviewRequired: boolean }).warnings).toEqual([]);
    expect((same.data as { reviewRequired: boolean }).reviewRequired).toBe(false);
    expect(same.summary).not.toContain('REVIEW REQUIRED');
    // the bar's skin fraction is 0.5: a coupon of skin 0.05 at density 0.4, m = 1.5 has the E factor (0.05 + 0.95 x 0.253) over the part's (0.5 + 0.5 x 0.253)
    const thin = recordCoupon(withCoupons, 'g-g13', 0.4, 'z', 500, 'gyroid', 0.05, { replace: true, ...G13_SHEAR });
    const result = printedWith(thin, { measured: { shearXz: 'g-g13' } });
    expect(result.rejected).not.toBe(true);
    const data = result.data as { warnings: string[]; reviewRequired: boolean };
    expect(data.reviewRequired).toBe(true);
    const core = 0.4 ** 1.5;
    const ratio = (0.05 + 0.95 * core) / (0.5 + 0.5 * core);
    expect(data.warnings).toHaveLength(1);
    expect(data.warnings[0]).toContain('skin fraction 0.05');
    expect(data.warnings[0]).toContain('0.5000');
    expect(data.warnings[0]).toContain(ratio.toPrecision(3));
    expect(result.summary).toContain('REVIEW REQUIRED');
    expect(result.document.analysis?.cases[bar.analysisId]?.printed?.[bar.boxId]?.measured).toEqual({ shearXz: 'g-g13' });
  });

  it('recomputes the skin mismatch at deck time and in check_analysis when the part changes after set_print_idealization (FLL-D29..D32)', () => {
    const printed = printedWith(withCoupons, { measured: MEASURED }).document;
    const deckLines = (doc: CadDocument): string[] => {
      const { constraints } = bar;
      const mesh = barMesh(doc, bar.analysisId, bar.boxId, {
        [`C_${constraints['x0']}`]: X0_NODES,
        [`C_${constraints['nodeA']}`]: [1],
        [`C_${constraints['nodeB']}`]: [3],
      });
      const deck = writeInp(doc, bar.analysisId, mesh);
      if ('code' in deck) throw new Error(`${deck.code}: ${deck.message}`);
      return deck.text.split('\n');
    };
    const itemsOf = (doc: CadDocument): { code: string; severity: string; ids: string[]; message: string; remediation: string }[] =>
      (
        execute(doc, 'check_analysis', { analysisId: bar.analysisId }).data as {
          items: { code: string; severity: string; ids: string[]; message: string; remediation: string }[];
        }
      ).items;
    // unchanged part: the coupons' skin fraction (0.5) is the part's: no review line, no item
    expect(deckLines(printed).filter((line) => line.startsWith('** REVIEW REQUIRED'))).toEqual([]);
    expect(itemsOf(printed).filter((entry) => entry.code === 'FLL_PRINT_SKIN_MISMATCH')).toEqual([]);
    // the part doubles in size: its skin fraction falls, three coupons (shear xz, nu12, nu13) no longer match it
    const scaled = execute(printed, 'scale_entity', { id: bar.boxId, factor: 2 }).document;
    const review = deckLines(scaled).filter((line) => line.startsWith('** REVIEW REQUIRED: '));
    expect(review).toHaveLength(3);
    expect(review.join('\n')).toContain("coupon 'g-g13' has skin fraction 0.5");
    expect(review.join('\n')).toContain('x as stiff as the part by the E law');
    const mismatch = itemsOf(scaled).filter((entry) => entry.code === 'FLL_PRINT_SKIN_MISMATCH');
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.severity).toBe('warning');
    expect(mismatch[0]?.ids).toEqual([bar.analysisId, bar.boxId]);
    expect(mismatch[0]?.message).toContain(`printed part '${bar.boxId}'`);
    expect(mismatch[0]?.message).toContain("coupon 'g-nu12' has skin fraction 0.5");
    expect(mismatch[0]?.remediation).toContain('record a coupon with the part');
    // no measured coupon, no review
    const plain = execute(bar.doc, 'set_print_idealization', print()).document;
    const plainScaled = execute(plain, 'scale_entity', { id: bar.boxId, factor: 2 }).document;
    expect(deckLines(plainScaled).filter((line) => line.startsWith('** REVIEW REQUIRED'))).toEqual([]);
    expect(itemsOf(plainScaled).filter((entry) => entry.code === 'FLL_PRINT_SKIN_MISMATCH')).toEqual([]);
  });

  it('keeps the positive-definiteness check (FLL_PRINT_STIFFNESS) for measured constants and names the coupons and the Poisson ratios used', () => {
    const doc = recordCoupon(withCoupons, 'g-nu12', 0.4, 'xy', 800, 'gyroid', 0.5, { replace: true, poisson: { pair: 'xy', value: 0.95 } });
    const both = recordCoupon(doc, 'g-nu13', 0.4, 'xy', 800, 'gyroid', 0.5, { replace: true, poisson: { pair: 'xz', value: 0.95 } });
    const result = printedWith(both, { measured: { poissonXy: 'g-nu12', poissonXz: 'g-nu13' } });
    expect(codeOf(result)).toBe('FLL_PRINT_STIFFNESS');
    expect(result.summary).toContain('nu12 0.95');
    expect(result.summary).toContain('nu13 = nu23 0.95');
    expect(result.summary).toContain('g-nu12, g-nu13');
    expectNoOp(result, both);
  });

  it('re-derives from the coupon bag: a coupon moved to another density makes the deck properties refuse', () => {
    const printed = printedWith(withCoupons, { measured: MEASURED }).document;
    const stored = printed.analysis?.cases[bar.analysisId]?.printed?.[bar.boxId];
    expect(stored?.measured).toEqual(MEASURED);
    const moved = recordCoupon(printed, 'g-g13', 0.2, 'z', 500, 'gyroid', 0.5, { replace: true, ...G13_SHEAR });
    const solved = printedProperties(moved, bar.boxId, stored!);
    expect('code' in solved && solved.code).toBe('FLL_PRINT_COUPON_MISMATCH');
  });
});

describe('remove_print_coupon', () => {
  const fitted = (): CadDocument => {
    const doc = recordCoupon(recordCoupon(bar.doc, 'xy-20', 0.2, 'xy', 400), 'xy-60', 0.6, 'xy', 1100);
    return printedWith(doc, { infillExponent: { fitDirection: 'xy' } }).document;
  };

  it('removes a coupon nothing depends on, from the bag and the order, and changes nothing else', () => {
    const doc = measuredPrintedBar();
    const result = execute(doc, 'remove_print_coupon', { id: 'spare' });
    expect(result.affected).toEqual(['spare']);
    expect(result.document.analysis?.printCoupons?.['spare']).toBeUndefined();
    expect(result.document.analysis?.printCouponOrder).toEqual(['g-nu12', 'g-nu13', 'g-g13']);
    expect(result.document.analysis?.printCoupons?.['g-g13']).toEqual(doc.analysis?.printCoupons?.['g-g13']);
    expect(result.document.analysis?.cases).toEqual(doc.analysis?.cases);
    expect(result.document.order).toEqual(doc.order);
    expect(result.summary).toContain("removed 'spare'");
  });

  it('is pure', () => {
    const doc = recordCoupon(bar.doc, 'c', 0.3, 'xy', 700);
    expectPure(doc, () => execute(doc, 'remove_print_coupon', { id: 'c' }));
  });

  it('refuses an unknown id (FLL_PRINT_COUPON_NOT_FOUND) and a reserved one (registry)', () => {
    const doc = recordCoupon(bar.doc, 'c', 0.3, 'xy', 700);
    const result = execute(doc, 'remove_print_coupon', { id: 'nope' });
    expect(codeOf(result)).toBe('FLL_PRINT_COUPON_NOT_FOUND');
    expectNoOp(result, doc);
    expect(codeOf(execute(doc, 'remove_print_coupon', { id: 'constructor' }))).toBe('CMD_RESERVED_ID');
    expectNoOp(execute(bar.doc, 'remove_print_coupon', { id: 'c' }), bar.doc);
  });

  it('refuses a coupon a measured idealization names, listing the part, until the idealization is cleared', () => {
    const printed = printedWith(withCoupons, { measured: { shearXz: 'g-g13' } }).document;
    const refused = execute(printed, 'remove_print_coupon', { id: 'g-g13' });
    expect(codeOf(refused)).toBe('FLL_PRINT_COUPON_IN_USE');
    expect(refused.summary).toContain(`${bar.analysisId}/${bar.boxId}`);
    expectNoOp(refused, printed);
    expect(execute(printed, 'remove_print_coupon', { id: 'g-nu12' }).affected).toEqual(['g-nu12']);
    const cleared = execute(printed, 'set_print_idealization', { analysisId: bar.analysisId, entityId: bar.boxId, clear: true }).document;
    expect(execute(cleared, 'remove_print_coupon', { id: 'g-g13' }).affected).toEqual(['g-g13']);
  });

  it('refuses a coupon the fitted exponent was built from, but not another coupon of the same pattern', () => {
    const doc = recordCoupon(fitted(), 'other', 0.9, 'z', 1400);
    const stored = doc.analysis?.cases[bar.analysisId]?.printed?.[bar.boxId];
    expect(stored?.exponent.couponIds).toEqual(['xy-20', 'xy-60']);
    expect(codeOf(execute(doc, 'remove_print_coupon', { id: 'xy-20' }))).toBe('FLL_PRINT_COUPON_IN_USE');
    expect(execute(doc, 'remove_print_coupon', { id: 'other' }).affected).toEqual(['other']);
  });

  it('treats a fit stored without couponIds as depending on every coupon of its infill pattern', () => {
    const doc = recordCoupon(fitted(), 'other', 0.9, 'z', 1400);
    const stored = doc.analysis?.cases[bar.analysisId]?.printed?.[bar.boxId];
    const { couponIds, ...exponent } = stored!.exponent;
    void couponIds;
    const legacy: CadDocument = {
      ...doc,
      analysis: {
        ...doc.analysis!,
        cases: {
          ...doc.analysis!.cases,
          [bar.analysisId]: { ...doc.analysis!.cases[bar.analysisId]!, printed: { [bar.boxId]: { ...stored!, exponent } } },
        },
      },
    };
    expect(codeOf(execute(legacy, 'remove_print_coupon', { id: 'other' }))).toBe('FLL_PRINT_COUPON_IN_USE');
    const grid = recordCoupon(legacy, 'grid-1', 0.4, 'xy', 600, 'grid');
    expect(execute(grid, 'remove_print_coupon', { id: 'grid-1' }).affected).toEqual(['grid-1']);
  });
});

describe('load validation of measured data', () => {
  type Bag = Record<string, unknown>;
  const rawOf = (doc: unknown): Bag => JSON.parse(JSON.stringify(doc)) as Bag;
  const dig = (root: unknown, ...path: string[]): Bag => path.reduce<unknown>((node, key) => (node as Bag)[key], root) as Bag;
  const printed = printedWith(withCoupons, { measured: MEASURED }).document;
  const fittedDoc = ((): CadDocument => {
    const doc = recordCoupon(recordCoupon(bar.doc, 'xy-20', 0.2, 'xy', 400), 'xy-60', 0.6, 'xy', 1100);
    return printedWith(doc, { infillExponent: { fitDirection: 'xy' } }).document;
  })();
  const errorsAfter = (edit: (analysis: Bag) => void, source: CadDocument = printed): string => {
    const raw = rawOf(source);
    edit(dig(raw, 'analysis'));
    return printErrors(raw).join('\n');
  };
  const part = (analysis: Bag): Bag => Object.values(dig(analysis, 'cases', bar.analysisId, 'printed'))[0] as Bag;

  it('accepts a valid slice and refuses every malformed measured field, naming the path', () => {
    expect(printErrors(rawOf(printed))).toEqual([]);
    expect(printErrors(rawOf(fittedDoc))).toEqual([]);
    expect(errorsAfter((a) => (part(a)['measured'] = 4))).toMatch(/measured: must be a record/);
    expect(errorsAfter((a) => (part(a)['measured'] = { shearXy: 'g-g13' }))).toMatch(/unknown key/);
    expect(errorsAfter((a) => (part(a)['measured'] = { shearXz: '' }))).toMatch(/must be a coupon id/);
    expect(errorsAfter((a) => (part(a)['measured'] = { shearXz: 'ghost' }))).toMatch(/not a recorded coupon/);
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-g13')['shear'] = 3))).toMatch(/shear: must be a record/);
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-g13')['shear'] = { modulusMpa: -1 }))).toMatch(
      /shear.modulusMpa must be a number > 0/,
    );
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-nu12', 'poisson')['value'] = 1.5))).toMatch(
      /poisson.value must be a number in \(-1, 1\)/,
    );
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-nu12', 'poisson')['pair'] = 'yz'))).toMatch(/poisson.pair must be xy or xz/);
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-nu12')['direction'] = 'z'))).toMatch(/pulled in the build plane/);
  });

  it('refuses dangling, duplicate and non-text exponent.couponIds on load, naming the path', () => {
    const ids = (analysis: Bag): Bag => dig(part(analysis), 'exponent');
    expect(errorsAfter((a) => (ids(a)['couponIds'] = ['xy-20', 'ghost']), fittedDoc)).toMatch(/exponent.couponIds names 'ghost'/);
    expect(errorsAfter((a) => (ids(a)['couponIds'] = ['xy-20', 'xy-20']), fittedDoc)).toMatch(/lists an id twice/);
    expect(errorsAfter((a) => (ids(a)['couponIds'] = [1]), fittedDoc)).toMatch(/list of coupon ids/);
    expect(errorsAfter((a) => (ids(a)['couponIds'] = 'xy-20'), fittedDoc)).toMatch(/list of coupon ids/);
  });
});
