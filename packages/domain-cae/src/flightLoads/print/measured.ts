/** 14 FLL-M3 measured shear / Poisson coupons: resolve the coupon ids of a printed idealization into constants (MPa, ratios), refuse a coupon that does not match the part, find the parts a coupon feeds. */

import type { AnalysisModel } from '@core/model/analysis';
import type { PrintCoupon, PrintIdealization, PrintMeasured } from '@core/model/printIdealization';
import type { CadDocument } from '@core/model/types';
import { pow } from '@lib/pow';
import { analysisOf } from '../../shared/access';

/** Constants measured on coupons; absent members keep the derived value of FLL-D21 (G12 is always derived: one in-plane modulus). */
export interface MeasuredConstants {
  readonly nu12?: number;
  readonly nu13?: number;
  /** MPa. */
  readonly G13?: number;
}

export interface MeasuredResolved {
  readonly constants: MeasuredConstants;
  /** One line per measured value: coupon, its density and skin fraction against the part's. */
  readonly notes: readonly string[];
  /** Skin-fraction mismatches between a coupon and the part (the value is used unscaled). */
  readonly warnings: readonly string[];
}

/** Density tolerance for "the part's own density". */
const DENSITY_TOLERANCE = 1e-9;
/** Skin-fraction gap between a coupon and the part above which a warning is raised. */
const SKIN_GAP = 0.01;

interface Slot {
  readonly key: keyof PrintMeasured;
  readonly label: string;
  readonly read: (coupon: PrintCoupon) => number | undefined;
  readonly target: keyof MeasuredConstants;
}

const SLOTS: readonly Slot[] = [
  { key: 'shearXz', label: 'shear xz (G13 = G23)', target: 'G13', read: (c) => c.shear?.modulusMpa },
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

/** The coupon records the measured ids of the printed parts name (null for a missing one), by id; undefined when no part names any. Hashed with the case: a replaced coupon changes the deck. */
export function measuredCouponRecords(
  doc: CadDocument,
  printed: Readonly<Record<string, PrintIdealization>>,
): Record<string, PrintCoupon | null> | undefined {
  const bag = analysisOf(doc).printCoupons ?? {};
  const ids = [...new Set(Object.values(printed).flatMap((print) => measuredIds(print.measured)))].sort();
  return ids.length === 0 ? undefined : Object.fromEntries(ids.map((id) => [id, Object.hasOwn(bag, id) ? (bag[id] ?? null) : null]));
}

/** E factor of a skin fraction at the infill density and exponent: f + (1 - f) density^m. */
const eFactor = (skin: number, density: number, exponent: number): number => skin + (1 - skin) * pow(density, exponent);

/**
 * Constants of the coupons `print.measured` names. No law of G or nu with infill density or skin exists in the sources, so a coupon is used as measured and only when it was made at the part's own infill pattern and density.
 * A Poisson coupon must have been pulled in the build plane (direction xy): a coupon pulled along the build direction measures nu31, not nu13.
 * @failure unknown coupon, other pattern or density, the coupon lacks that measurement, or a Poisson coupon pulled along z -> a reason string (FLL_PRINT_COUPON_MISMATCH)
 */
export function resolveMeasured(doc: CadDocument, print: PrintIdealization, skinFraction: number): MeasuredResolved | string {
  const bag = analysisOf(doc).printCoupons ?? {};
  const constants: { -readonly [K in keyof MeasuredConstants]: number } = {};
  const notes: string[] = [];
  const warnings: string[] = [];
  for (const slot of SLOTS) {
    const id = print.measured?.[slot.key];
    if (id === undefined) continue;
    const coupon = Object.hasOwn(bag, id) ? bag[id] : undefined;
    if (coupon === undefined) return `measured ${slot.label}: coupon '${id}' is not recorded`;
    const value = slot.read(coupon);
    if (value === undefined) return `measured ${slot.label}: coupon '${id}' carries no ${slot.label} measurement`;
    if (slot.key !== 'shearXz' && coupon.direction !== 'xy')
      return `measured ${slot.label}: coupon '${id}' was pulled along the build direction (z), which measures nu31 = nu13 E_z / E_xy, not nu13: use a coupon pulled in the build plane (direction xy)`;
    if (coupon.pattern !== print.infill.pattern || Math.abs(coupon.infillDensity - print.infill.density) > DENSITY_TOLERANCE)
      return `measured ${slot.label}: coupon '${id}' is ${coupon.pattern} at infill ${coupon.infillDensity}, the part is ${print.infill.pattern} at ${print.infill.density} (no sourced law of shear or Poisson ratio with infill density: record a coupon at the part's own pattern and density)`;
    constants[slot.target] = value;
    notes.push(
      `${slot.label} = ${value}${slot.target.startsWith('G') ? ' MPa' : ''} measured on coupon '${id}' (infill ${coupon.infillDensity}, skin fraction ${coupon.skinFraction}; part skin fraction ${skinFraction.toPrecision(4)}), applied as measured with no skin correction`,
    );
    if (Math.abs(coupon.skinFraction - skinFraction) > SKIN_GAP) {
      const ratio =
        eFactor(coupon.skinFraction, print.infill.density, print.exponent.value) /
        eFactor(skinFraction, print.infill.density, print.exponent.value);
      warnings.push(
        `${slot.label}: coupon '${id}' has skin fraction ${coupon.skinFraction}, the part ${skinFraction.toPrecision(4)}: the coupon is ${ratio.toPrecision(3)} x as stiff as the part by the E law (f + (1 - f) density^m), and its value is used unscaled`,
      );
    }
  }
  return { constants, notes, warnings };
}

/** What stays unmeasured: the derived constants still in force, for `unverifiedReasons`. */
export function unmeasuredItems(measured: PrintMeasured | undefined, nu: number, nuSource: string): string[] {
  const items: string[] = [];
  if (measured?.poissonXy === undefined) items.push(`nu12 = ${nu} from ${nuSource}`);
  if (measured?.poissonXz === undefined) items.push(`nu13 = nu23 = ${nu} from ${nuSource}`);
  items.push('G12 = E_xy / (2 (1 + nu12)) (one in-plane modulus: the build plane is transversely isotropic, G12 is never measured)');
  if (measured?.shearXz === undefined)
    items.push('G13 = G23 = E_z / (2 (1 + nu13)) (the through-build shear uses the build-direction modulus)');
  return items;
}

/**
 * Printed parts that depend on `coupon`: `fitted` = their exponent was fitted from it (a fit stored before `couponIds` existed counts for every coupon of its infill pattern), `measured` = they name it in `measured`.
 * Each entry is `analysisId/entityId`.
 */
export function couponUsers(model: AnalysisModel, coupon: PrintCoupon): { readonly fitted: string[]; readonly measured: string[] } {
  const fitted: string[] = [];
  const measured: string[] = [];
  for (const [analysisId, analysisCase] of Object.entries(model.cases)) {
    for (const [entityId, print] of Object.entries(analysisCase.printed ?? {})) {
      const { exponent } = print;
      const user = `${analysisId}/${entityId}`;
      if (
        exponent.basis === 'fit' &&
        (exponent.couponIds === undefined ? print.infill.pattern === coupon.pattern : exponent.couponIds.includes(coupon.id))
      )
        fitted.push(user);
      if (measuredIds(print.measured).includes(coupon.id)) measured.push(user);
    }
  }
  return { fitted, measured };
}
