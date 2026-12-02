/** 14 FLL-M3 measured shear / Poisson coupons: resolve the coupon ids of a printed idealization into constants (MPa, ratios), refusing a coupon that does not match the part. */

import type { PrintCoupon, PrintIdealization, PrintMeasured } from '@core/model/printIdealization';
import type { CadDocument } from '@core/model/types';
import { analysisOf } from '../../shared/access';

/** Constants measured on coupons; absent members keep the isotropic-like assumption of FLL-D21. */
export interface MeasuredConstants {
  readonly nu12?: number;
  readonly nu13?: number;
  /** MPa. */
  readonly G12?: number;
  readonly G13?: number;
}

export interface MeasuredResolved {
  readonly constants: MeasuredConstants;
  /** One line per measured value: coupon, its density and skin fraction against the part's. */
  readonly notes: readonly string[];
}

/** Density tolerance for "the part's own density". */
const DENSITY_TOLERANCE = 1e-9;

interface Slot {
  readonly key: keyof PrintMeasured;
  readonly label: string;
  readonly read: (coupon: PrintCoupon) => number | undefined;
  readonly target: keyof MeasuredConstants;
}

const SLOTS: readonly Slot[] = [
  { key: 'shearXy', label: 'shear xy (G12)', target: 'G12', read: (c) => (c.shear?.plane === 'xy' ? c.shear.modulusMpa : undefined) },
  { key: 'shearXz', label: 'shear xz (G13 = G23)', target: 'G13', read: (c) => (c.shear?.plane === 'xz' ? c.shear.modulusMpa : undefined) },
  { key: 'poissonXy', label: 'Poisson xy (nu12)', target: 'nu12', read: (c) => (c.poisson?.pair === 'xy' ? c.poisson.value : undefined) },
  {
    key: 'poissonXz',
    label: 'Poisson xz (nu13 = nu23)',
    target: 'nu13',
    read: (c) => (c.poisson?.pair === 'xz' ? c.poisson.value : undefined),
  },
];

/** Coupon ids named by `measured`. */
export const measuredIds = (measured: PrintMeasured | undefined): readonly string[] =>
  SLOTS.flatMap((slot) => {
    const id = measured?.[slot.key];
    return id === undefined ? [] : [id];
  });

/**
 * Constants of the coupons `print.measured` names. No law of G or nu with infill density or skin exists in the sources, so a coupon is used as measured and only when it was made at the part's own infill pattern and density.
 * @failure unknown coupon, other pattern or density, or the coupon lacks that measurement -> a reason string (FLL_PRINT_COUPON_MISMATCH)
 */
export function resolveMeasured(doc: CadDocument, print: PrintIdealization, skinFraction: number): MeasuredResolved | string {
  const bag = analysisOf(doc).printCoupons ?? {};
  const constants: { -readonly [K in keyof MeasuredConstants]: number } = {};
  const notes: string[] = [];
  for (const slot of SLOTS) {
    const id = print.measured?.[slot.key];
    if (id === undefined) continue;
    const coupon = Object.hasOwn(bag, id) ? bag[id] : undefined;
    if (coupon === undefined) return `measured ${slot.label}: coupon '${id}' is not recorded`;
    const value = slot.read(coupon);
    if (value === undefined) return `measured ${slot.label}: coupon '${id}' carries no ${slot.label} measurement`;
    if (coupon.pattern !== print.infill.pattern || Math.abs(coupon.infillDensity - print.infill.density) > DENSITY_TOLERANCE)
      return `measured ${slot.label}: coupon '${id}' is ${coupon.pattern} at infill ${coupon.infillDensity}, the part is ${print.infill.pattern} at ${print.infill.density} (no sourced law of shear or Poisson ratio with infill density: record a coupon at the part's own pattern and density)`;
    constants[slot.target] = value;
    notes.push(
      `${slot.label} = ${value}${slot.target.startsWith('G') ? ' MPa' : ''} measured on coupon '${id}' (infill ${coupon.infillDensity}, skin fraction ${coupon.skinFraction}; part skin fraction ${skinFraction.toPrecision(4)}), applied as measured with no skin correction`,
    );
  }
  return { constants, notes };
}

/** What stays unmeasured: the isotropic-like assumptions still in force, for `unverifiedReasons`. */
export function unmeasuredItems(measured: PrintMeasured | undefined, nu: number, nuSource: string): string[] {
  const items: string[] = [];
  if (measured?.poissonXy === undefined) items.push(`nu12 = ${nu} from ${nuSource}`);
  if (measured?.poissonXz === undefined) items.push(`nu13 = nu23 = ${nu} from ${nuSource}`);
  if (measured?.shearXy === undefined) items.push('G12 = E_xy / (2 (1 + nu12))');
  if (measured?.shearXz === undefined)
    items.push('G13 = G23 = E_z / (2 (1 + nu13)) (the through-build shear uses the build-direction modulus)');
  return items;
}
