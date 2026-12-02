/** 14 FLL-M3: printed-part (FDM) idealization of a part of an analysis case, and the coupon records the infill exponent is fitted from. */

import type { Vec3 } from './vectors';

export const PRINT_PATTERNS = ['gyroid', 'grid', 'lightning', 'honeycomb'] as const;
export type PrintPattern = (typeof PRINT_PATTERNS)[number];

/** Where a measured or quoted value comes from (a coupon test report, a data sheet, a paper). */
export interface PrintSource {
  readonly citation: string;
  readonly locator?: string;
  readonly url?: string;
  readonly accessed?: string;
  readonly note?: string;
}

/** Measured modulus (and optionally strength) of a printed coupon pulled along the build plane (`xy`) or along the build direction (`z`). */
export interface PrintCoupon {
  readonly id: string;
  readonly pattern: PrintPattern;
  /** Infill volume fraction of the coupon, in (0, 1]; 1 = solid. */
  readonly infillDensity: number;
  readonly direction: 'xy' | 'z';
  /** Skin fraction of the coupon in [0, 1): the volume share of its walls and top / bottom layers (the coupon modulus includes them). */
  readonly skinFraction: number;
  readonly modulusMpa: number;
  readonly utsMpa?: number;
  /** Measured shear modulus of the same print settings: `xy` = in-plane G12, `xz` = through-build G13 (= G23). */
  readonly shear?: { readonly plane: PrintPair; readonly modulusMpa: number };
  /** Measured Poisson ratio of the same print settings: `xy` = nu12 (load and contraction both in the build plane), `xz` = nu13 (load in the plane, contraction along the build direction; nu23 = nu13). */
  readonly poisson?: { readonly pair: PrintPair; readonly value: number };
  readonly source: PrintSource;
}

/** Direction pair of a measured shear modulus or Poisson ratio: in the build plane (`xy`) or between the plane and the build direction (`xz`). */
type PrintPair = 'xy' | 'xz';

/** Coupon ids whose measured shear / Poisson values replace the isotropic-like assumptions of one idealization (resolved from the coupon bag at deck time). */
export interface PrintMeasured {
  readonly shearXy?: string;
  readonly shearXz?: string;
  readonly poissonXy?: string;
  readonly poissonXz?: string;
}

/** The exponent m of E_core = E_solid * density^m and where it comes from. */
export interface PrintExponent {
  readonly value: number;
  readonly basis: 'given' | 'fit';
  /** `given`: the caller's source. `fit`: the coupons (and direction) the value was least-squares fitted from. */
  readonly source: PrintSource;
  /** `fit`: the ids of the coupons the value was fitted from (removing one of them is refused). */
  readonly couponIds?: readonly string[];
}

/** Solid (infill 100 %) coupon values of the printer / material / settings: all moduli and strengths in MPa. */
interface PrintSolidCoupon {
  readonly E_xyMpa: number;
  readonly E_zMpa: number;
  readonly uts_xyMpa: number;
  readonly uts_zMpa: number;
  readonly source: PrintSource;
}

export interface PrintIdealization {
  /** Perimeter walls and their line width (mm): skin thickness = walls x lineWidthMm laterally. */
  readonly walls: number;
  readonly lineWidthMm: number;
  readonly layerHeightMm: number;
  /** Solid top and bottom layers (along `layerAxis`): thickness = topBottomLayers x layerHeightMm. */
  readonly topBottomLayers: number;
  readonly infill: { readonly pattern: PrintPattern; readonly density: number };
  /** Build direction (unit vector, document frame): material direction 3 of the orthotropic model. */
  readonly layerAxis: Vec3;
  readonly coupon: PrintSolidCoupon;
  readonly exponent: PrintExponent;
  readonly measured?: PrintMeasured;
}
