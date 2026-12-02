/**
 * 14 FLL-M3 leftovers: measured shear / Poisson coupons (record_print_coupon shear / poisson, set_print_idealization measured) and remove_print_coupon.
 * Oracles: a measured G / nu is the constant of the deck (no scaling), an unmeasured pair keeps G = E / (2 (1 + nu)); a coupon that a printed part depends on is never removed.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { printedProperties } from '@cae/flightLoads/print/properties';
import { printErrors } from '@cae/flightLoads/print/validate';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { X0_NODES, barDocument, barMesh } from './deckFixtures';
import { BAR_PRINT, COUPON_SOURCE, recordCoupon } from './printFixtures';

const bar = barDocument();
const codeOf = (result: ReturnType<typeof execute>): string | undefined => result.error?.code;
const print = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  analysisId: bar.analysisId,
  entityId: bar.boxId,
  ...BAR_PRINT,
  ...overrides,
});

/** The bar document with an in-plane shear + nu12 coupon and a through-build shear + nu13 coupon, both gyroid at the BAR_PRINT density 0.4. */
function withMeasuredCoupons(): CadDocument {
  const inPlane = recordCoupon(bar.doc, 'g-xy', 0.4, 'xy', 800, 'gyroid', 0.5, {
    shear: { plane: 'xy', modulus: { value: 0.7, unit: 'GPa' } },
    poisson: { pair: 'xy', value: 0.35 },
  });
  return recordCoupon(inPlane, 'g-xz', 0.4, 'z', 500, 'gyroid', 0.5, {
    shear: { plane: 'xz', modulus: { value: 400, unit: 'MPa' } },
    poisson: { pair: 'xz', value: 0.25 },
  });
}
const MEASURED = { shearXy: 'g-xy', shearXz: 'g-xz', poissonXy: 'g-xy', poissonXz: 'g-xz' };

function printedWith(doc: CadDocument, overrides: Record<string, unknown> = {}): ReturnType<typeof execute> {
  return execute(doc, 'set_print_idealization', print(overrides));
}

describe('record_print_coupon with shear and Poisson', () => {
  it('stores the shear modulus in MPa and the Poisson ratio with the coupon', () => {
    const doc = withMeasuredCoupons();
    const coupon = doc.analysis?.printCoupons?.['g-xy'];
    expect(coupon?.shear).toEqual({ plane: 'xy', modulusMpa: 700 });
    expect(coupon?.poisson).toEqual({ pair: 'xy', value: 0.35 });
    expect(doc.analysis?.printCouponOrder).toEqual(['g-xy', 'g-xz']);
  });

  it('refuses a shear modulus with a bad unit or sign, and an out-of-range Poisson ratio', () => {
    const base = {
      id: 'c',
      pattern: 'gyroid',
      skinFraction: 0,
      infillDensity: 0.4,
      direction: 'xy',
      modulus: { value: 800, unit: 'MPa' },
      source: COUPON_SOURCE,
    };
    const badUnit = execute(bar.doc, 'record_print_coupon', { ...base, shear: { plane: 'xy', modulus: { value: 5, unit: 'mm' } } });
    expect(codeOf(badUnit)).toBe('FLL_PRINT_PARAM');
    expectNoOp(badUnit, bar.doc);
    const negative = execute(bar.doc, 'record_print_coupon', { ...base, shear: { plane: 'xy', modulus: { value: -5, unit: 'MPa' } } });
    expect(codeOf(negative)).toBe('FLL_PRINT_PARAM');
    const poisson = execute(bar.doc, 'record_print_coupon', { ...base, poisson: { pair: 'xy', value: 1.2 } });
    expect(poisson.rejected).toBe(true);
    expectNoOp(poisson, bar.doc);
  });
});

describe('set_print_idealization with measured coupons', () => {
  it('uses the measured G and nu as they are and keeps the assumption of the unmeasured pair', () => {
    const doc = withMeasuredCoupons();
    const all = printedWith(doc, { measured: MEASURED });
    expect(all.rejected).not.toBe(true);
    const effective = (all.data as { effective: Record<string, number> }).effective;
    expect(effective['G_xy']).toBe(700);
    expect(effective['G_z']).toBe(400);
    expect(effective['nu']).toBe(0.35);
    expect(effective['nu13']).toBe(0.25);
    const partial = printedWith(doc, { measured: { shearXy: 'g-xy' } });
    const part = (partial.data as { effective: Record<string, number> }).effective;
    expect(part['G_xy']).toBe(700);
    expect(part['nu']).toBe(0.3);
    expect(part['G_z']).toBeCloseTo((1500 * (0.5 + 0.5 * 0.4 ** 1.5)) / 2.6, 9);
  });

  it('drops exactly the reasons of the measured pairs and keeps the others', () => {
    const doc = withMeasuredCoupons();
    const reasons = (measured: Record<string, string> | undefined): string => {
      const result = printedWith(doc, measured === undefined ? {} : { measured });
      return (result.data as { unverifiedReasons: string[] }).unverifiedReasons.join('\n');
    };
    const none = reasons(undefined);
    expect(none).toContain('not coupon-measured: nu12 = 0.3');
    expect(none).toContain('G12 = E_xy / (2 (1 + nu12))');
    const all = reasons(MEASURED);
    expect(all).not.toContain('not coupon-measured');
    expect(all).toContain("shear xy (G12) = 700 MPa measured on coupon 'g-xy'");
    expect(all).toContain('no sourced law of G or nu');
    expect(all).toContain('skin fraction is a first-order estimate');
    const shearOnly = reasons({ shearXy: 'g-xy', shearXz: 'g-xz' });
    expect(shearOnly).toContain('nu12 = 0.3');
    expect(shearOnly).not.toContain('G12 = E_xy / (2');
    expect(shearOnly).not.toContain('G13 = G23 = E_z');
  });

  it('writes the measured constants into the engineering-constants card of the deck', () => {
    const printed = printedWith(withMeasuredCoupons(), { measured: MEASURED }).document;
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
    expect(row.slice(3)).toEqual([0.35, 0.25, 0.25, 700, 400]);
    expect(Number(lines[at + 2])).toBe(400);
  });

  it('refuses unknown coupons, a missing measurement, another pattern or density, with FLL_PRINT_COUPON_MISMATCH', () => {
    const doc = withMeasuredCoupons();
    const cases: [string, CadDocument, Record<string, string>, RegExp][] = [
      ['unknown', doc, { shearXy: 'nope' }, /not recorded/],
      ['wrong plane', doc, { shearXy: 'g-xz' }, /carries no shear xy/],
      ['no poisson', recordCoupon(doc, 'plain', 0.4, 'xy', 800), { poissonXy: 'plain' }, /carries no Poisson xy/],
      [
        'other density',
        recordCoupon(doc, 'g-xy', 0.3, 'xy', 800, 'gyroid', 0.5, {
          replace: true,
          shear: { plane: 'xy', modulus: { value: 700, unit: 'MPa' } },
        }),
        { shearXy: 'g-xy' },
        /no sourced law of shear or Poisson ratio/,
      ],
      [
        'other pattern',
        recordCoupon(doc, 'g-xy', 0.4, 'xy', 800, 'grid', 0.5, {
          replace: true,
          shear: { plane: 'xy', modulus: { value: 700, unit: 'MPa' } },
        }),
        { shearXy: 'g-xy' },
        /is grid at infill 0.4/,
      ],
    ];
    for (const [label, source, measured, message] of cases) {
      const result = printedWith(source, { measured });
      expect(codeOf(result), label).toBe('FLL_PRINT_COUPON_MISMATCH');
      expect(result.summary, label).toMatch(message);
      expectNoOp(result, source);
    }
  });

  it('keeps the positive-definiteness check (FLL_PRINT_STIFFNESS) for measured constants', () => {
    const doc = recordCoupon(bar.doc, 'big-nu', 0.4, 'xy', 800, 'gyroid', 0.5, {
      shear: { plane: 'xy', modulus: { value: 700, unit: 'MPa' } },
      poisson: { pair: 'xy', value: 0.95 },
    });
    const both = recordCoupon(doc, 'big-nu-z', 0.4, 'z', 500, 'gyroid', 0.5, { poisson: { pair: 'xz', value: 0.95 } });
    const result = printedWith(both, { measured: { poissonXy: 'big-nu', poissonXz: 'big-nu-z' } });
    expect(codeOf(result)).toBe('FLL_PRINT_STIFFNESS');
    expectNoOp(result, both);
  });

  it('re-derives from the coupon bag: replacing the coupon at another density makes the deck properties refuse', () => {
    const doc = withMeasuredCoupons();
    const printed = printedWith(doc, { measured: MEASURED }).document;
    const stored = printed.analysis?.cases[bar.analysisId]?.printed?.[bar.boxId];
    expect(stored?.measured).toEqual(MEASURED);
    const moved = recordCoupon(printed, 'g-xy', 0.2, 'xy', 800, 'gyroid', 0.5, {
      replace: true,
      shear: { plane: 'xy', modulus: { value: 700, unit: 'MPa' } },
    });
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
    const doc = recordCoupon(withMeasuredCoupons(), 'spare', 0.1, 'z', 300);
    const result = execute(doc, 'remove_print_coupon', { id: 'spare' });
    expect(result.affected).toEqual(['spare']);
    expect(result.document.analysis?.printCoupons?.['spare']).toBeUndefined();
    expect(result.document.analysis?.printCouponOrder).toEqual(['g-xy', 'g-xz']);
    expect(result.document.analysis?.printCoupons?.['g-xy']).toEqual(doc.analysis?.printCoupons?.['g-xy']);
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
    const printed = printedWith(withMeasuredCoupons(), { measured: { shearXy: 'g-xy' } }).document;
    const refused = execute(printed, 'remove_print_coupon', { id: 'g-xy' });
    expect(codeOf(refused)).toBe('FLL_PRINT_COUPON_IN_USE');
    expect(refused.summary).toContain(`${bar.analysisId}/${bar.boxId}`);
    expectNoOp(refused, printed);
    expect(execute(printed, 'remove_print_coupon', { id: 'g-xz' }).affected).toEqual(['g-xz']);
    const cleared = execute(printed, 'set_print_idealization', { analysisId: bar.analysisId, entityId: bar.boxId, clear: true }).document;
    expect(execute(cleared, 'remove_print_coupon', { id: 'g-xy' }).affected).toEqual(['g-xy']);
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
  const printed = printedWith(withMeasuredCoupons(), { measured: MEASURED }).document;
  const errorsAfter = (edit: (analysis: Bag) => void): string => {
    const raw = rawOf(printed);
    edit(dig(raw, 'analysis'));
    return printErrors(raw).join('\n');
  };
  const part = (analysis: Bag): Bag => Object.values(dig(analysis, 'cases', bar.analysisId, 'printed'))[0] as Bag;

  it('accepts a valid slice and refuses every malformed measured field, naming the path', () => {
    expect(printErrors(rawOf(printed))).toEqual([]);
    expect(errorsAfter((a) => (part(a)['measured'] = 4))).toMatch(/measured: must be a record/);
    expect(errorsAfter((a) => (part(a)['measured'] = { bogus: 'g-xy' }))).toMatch(/unknown key/);
    expect(errorsAfter((a) => (part(a)['measured'] = { shearXy: '' }))).toMatch(/must be a coupon id/);
    expect(errorsAfter((a) => (part(a)['measured'] = { shearXy: 'ghost' }))).toMatch(/not a recorded coupon/);
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-xy')['shear'] = 3))).toMatch(/shear: must be a record/);
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-xy')['shear'] = { plane: 'yz', modulusMpa: -1 }))).toMatch(
      /plane must be xy or xz[\s\S]*modulusMpa must be a number > 0/,
    );
    expect(errorsAfter((a) => (dig(a, 'printCoupons', 'g-xy', 'poisson')['value'] = 1.5))).toMatch(
      /poisson.value must be a number in \(-1, 1\)/,
    );
    expect(errorsAfter((a) => (dig(part(a), 'exponent')['couponIds'] = [1]))).toMatch(/couponIds/);
  });
});
