/** record_print_coupon and fit_print_infill_exponent: the printed-coupon workflow of 14 FLL-M3 (record results with their source, fit the infill exponent). */

import { changed, report } from '@core/commands/noop';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { PRINT_PATTERNS, type PrintCoupon, type PrintPattern, type PrintSource } from '@core/model/printIdealization';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { analysisOf } from '../../shared/access';
import { quantitySchema } from '../../shared/schemas';
import { refuseFll } from '../codes';
import { fitPowerLaw, type PowerFit } from './homogenize';
import { couponUsers } from './measured';
import { pow } from '@lib/pow';

export const sourceSchema = z.object({
  citation: z.string().describe('Where the value comes from: a test report id, a data sheet, a paper (required, non-empty).'),
  locator: z.string().optional().describe('Table, page or test number inside the citation.'),
  url: z.string().optional().describe('Link to the source, when public.'),
  accessed: z.string().optional().describe('Date the source was read (YYYY-MM-DD).'),
  note: z.string().optional().describe('Test conditions: temperature, speed, standard, printer, filament.'),
});

/** `source` without its undefined members (exactOptionalPropertyTypes). */
export function cleanSource(source: z.infer<typeof sourceSchema>): PrintSource {
  return {
    citation: source.citation.trim(),
    ...(source.locator !== undefined ? { locator: source.locator } : {}),
    ...(source.url !== undefined ? { url: source.url } : {}),
    ...(source.accessed !== undefined ? { accessed: source.accessed } : {}),
    ...(source.note !== undefined ? { note: source.note } : {}),
  };
}

/** `quantity` in MPa, or a reason string (unknown unit or not a stress). */
export function toMpa(quantity: { readonly value: number; readonly unit: string }, what: string): number | string {
  const converted = convertValue(quantity.value, quantity.unit, 'MPa');
  if (isUnitFailure(converted)) return `${what}: ${converted.message}`;
  return converted.value > 0 && Number.isFinite(converted.value)
    ? converted.value
    : `${what} must be > 0 (got ${quantity.value} ${quantity.unit})`;
}

/** Recorded coupons of `pattern` and `direction`, in recording order. */
function couponsOf(analysis: ReturnType<typeof analysisOf>, pattern: PrintPattern, direction: 'xy' | 'z'): PrintCoupon[] {
  return (analysis.printCouponOrder ?? []).flatMap((id) => {
    const coupon = Object.hasOwn(analysis.printCoupons ?? {}, id) ? analysis.printCoupons?.[id] : undefined;
    return coupon !== undefined && coupon.pattern === pattern && coupon.direction === direction ? [coupon] : [];
  });
}

export interface CouponFit {
  readonly fit: PowerFit;
  readonly couponIds: readonly string[];
}

/** Modulus of the infill core of a coupon: its measured modulus is skin + core in parallel, E = f E_solid + (1 - f) E_core. */
const coreModulus = (coupon: PrintCoupon, solidMpa: number): number =>
  (coupon.modulusMpa - coupon.skinFraction * solidMpa) / (1 - coupon.skinFraction);

/**
 * Least-squares fit of E_core = C density^m through the recorded coupons of one pattern and direction, E_core the core modulus after the skin of each coupon is removed.
 * @failure fewer than 2 coupons or 2 distinct densities, or a coupon whose modulus is not above its skin share -> a reason string
 */
export function fitCoupons(
  analysis: ReturnType<typeof analysisOf>,
  pattern: PrintPattern,
  direction: 'xy' | 'z',
  solidMpa: number,
): CouponFit | string {
  const coupons = couponsOf(analysis, pattern, direction);
  const weak = coupons.filter((coupon) => !(coreModulus(coupon, solidMpa) > 0));
  if (weak.length > 0)
    return `coupon(s) ${weak.map((coupon) => coupon.id).join(', ')} have a modulus not above their skin share of the solid modulus ${solidMpa} MPa: the core modulus would be <= 0`;
  const fit = fitPowerLaw(coupons.map((coupon) => ({ density: coupon.infillDensity, modulus: coreModulus(coupon, solidMpa) })));
  return typeof fit === 'string'
    ? `${fit} (pattern ${pattern}, direction ${direction}: ${coupons.length} recorded)`
    : { fit, couponIds: coupons.map((coupon) => coupon.id) };
}

/**
 * @affects doc.analysis.printCoupons[id] and printCouponOrder (one coupon added or replaced; affected: [id])
 * @invariant the modulus and strength are stored in MPa; the source citation is required; the coupon changes no analysis (it is read by fit_print_infill_exponent)
 * @failure reserved id (registry CMD_RESERVED_ID), duplicate id without replace, non-stress or non-positive modulus / strength / shear modulus, a poisson on a z coupon, empty citation -> rejected (FLL_PRINT_PARAM / FLL_PRINT_COUPON_EXISTS); replace of a coupon a fitted exponent came from -> FLL_PRINT_COUPON_IN_USE (unchanged document)
 * @invariant replacing a coupon a part names in measured is accepted and the summary lists the parts (the input hash covers the measured coupon records, so their results go stale)
 */
export const recordPrintCoupon = defineCommand({
  name: 'record_print_coupon',
  description:
    'Record the result of a tensile test of a printed coupon (14 FLL): the infill pattern and density (volume fraction, 1 = solid), whether it was pulled in the build plane (xy) or along ' +
    'the build direction (z), the measured modulus (and optionally the ultimate strength) with their units, and the source (test report, citation; required). Optionally also a measured ' +
    'through-build shear modulus shear { modulus } (G13 = G23) and/or, for a coupon pulled in the build plane (direction xy), Poisson ratio poisson { pair xy (width, nu12) | xz (thickness, nu13), value } of the same print settings: ' +
    'set_print_idealization(measured { shearXz, poissonXy, poissonXz } = coupon ids) then uses them instead of the derived G13 and the material nu, only for a part of this coupon pattern AND infill density (no sourced law of G or nu with infill density exists; refused otherwise). ' +
    'In-plane G12 is always derived (one in-plane modulus). Coupons are shared by all analyses; they change no analysis by themselves (the fit and the idealization read them). Remove one with remove_print_coupon. ' +
    'replace: true corrects a recorded coupon, but is refused (FLL_PRINT_COUPON_IN_USE) while a fitted exponent was fitted from it; replacing a coupon a part names in measured is accepted and the summary lists those parts (their results are stale). ' +
    'llull ships no typical printed-part values: every number here is yours.',
  params: z.object({
    id: z.string().min(1).describe('Coupon id, unique in the document, e.g. "gyroid-25-xy-1".'),
    pattern: z.enum(PRINT_PATTERNS).describe('Infill pattern of the coupon: gyroid, grid, lightning or honeycomb.'),
    skinFraction: z
      .number()
      .min(0)
      .lt(1)
      .describe(
        'Volume share of the coupon walls and top / bottom layers in [0, 1) (0 = a pure-infill coupon), from its geometry and print settings (walls x lineWidth, layers x layerHeight over the coupon section). The measured modulus includes this skin; the fit removes it. Required: state how it was computed in source.note.',
      ),
    infillDensity: z.number().gt(0).max(1).describe('Infill volume fraction of the coupon in (0, 1]; 1 = solid.'),
    direction: z
      .enum(['xy', 'z'])
      .describe('xy: loaded in the build plane (along the layers); z: loaded along the build direction (across the layers).'),
    modulus: quantitySchema.describe('Measured Young modulus, e.g. { value: 1900, unit: "MPa" }.'),
    uts: quantitySchema.optional().describe('Measured ultimate tensile strength, e.g. { value: 19.3, unit: "MPa" }.'),
    shear: z
      .object({
        modulus: quantitySchema.describe(
          'Measured through-build shear modulus G13 (shear between the layers and the build direction), e.g. { value: 400, unit: "MPa" }.',
        ),
      })
      .optional()
      .describe(
        'Measured through-build shear modulus G13 (used as G13 = G23) of the same print settings (pattern, density, skin) as this coupon. In-plane G12 is never measured: the model has one in-plane modulus (the build plane is transversely isotropic), so G12 = E_xy / (2 (1 + nu12)). set_print_idealization uses it only for a part of this coupon pattern and infill density: no sourced law of shear with infill density exists, so it is applied as measured.',
      ),
    poisson: z
      .object({
        pair: z
          .enum(['xy', 'xz'])
          .describe(
            'xy: width contraction of the flat-printed coupon = nu12; xz: thickness contraction (along the build direction) = nu13, used as nu13 = nu23.',
          ),
        value: z
          .number()
          .gt(-1)
          .lt(1)
          .describe('Measured Poisson ratio (dimensionless, in (-1, 1)): contraction strain over the axial strain of the pull.'),
      })
      .optional()
      .describe(
        "Measured Poisson ratio of this coupon, which must have been printed flat and pulled in the build plane (direction xy; refused for z: a pull along the build direction measures nu31 = nu13 E_z / E_xy, not nu13). Used at the part's own pattern and density only, unscaled.",
      ),
    source: sourceSchema.describe('Provenance of the measurement (required).'),
    replace: z.boolean().optional().describe('Overwrite an existing coupon with this id (default false: refused).'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseFll(doc, 'record_print_coupon', code, message, [params.id], paths);
    if (params.source.citation.trim() === '')
      return fail('FLL_PRINT_PARAM', 'source.citation is empty: a coupon without a source is not recorded', ['source.citation']);
    const modulus = toMpa(params.modulus, 'modulus');
    if (typeof modulus === 'string') return fail('FLL_PRINT_PARAM', modulus, ['modulus']);
    const uts = params.uts === undefined ? undefined : toMpa(params.uts, 'uts');
    if (typeof uts === 'string') return fail('FLL_PRINT_PARAM', uts, ['uts']);
    const shear = params.shear === undefined ? undefined : toMpa(params.shear.modulus, 'shear.modulus');
    if (typeof shear === 'string') return fail('FLL_PRINT_PARAM', shear, ['shear.modulus']);
    const model = analysisOf(doc);
    const existing = Object.hasOwn(model.printCoupons ?? {}, params.id) ? model.printCoupons?.[params.id] : undefined;
    const known = existing !== undefined;
    if (known && params.replace !== true) return fail('FLL_PRINT_COUPON_EXISTS', `coupon '${params.id}' is already recorded`, ['id']);
    if (params.poisson !== undefined && params.direction !== 'xy')
      return fail(
        'FLL_PRINT_PARAM',
        `poisson needs a coupon pulled in the build plane (direction xy): pulled along z it measures nu31 = nu13 E_z / E_xy, not nu13`,
        ['poisson', 'direction'],
      );
    const users = existing === undefined ? { fitted: [], measured: [] } : couponUsers(model, existing);
    if (users.fitted.length > 0)
      return fail(
        'FLL_PRINT_COUPON_IN_USE',
        `coupon '${params.id}' is the source of the fitted exponent of ${users.fitted.join(', ')}: replacing it would leave that exponent with a source that no longer says what it was fitted from`,
        ['id'],
      );
    const coupon: PrintCoupon = {
      id: params.id,
      pattern: params.pattern,
      infillDensity: params.infillDensity,
      direction: params.direction,
      skinFraction: params.skinFraction,
      modulusMpa: modulus,
      ...(uts === undefined ? {} : { utsMpa: uts }),
      ...(shear === undefined ? {} : { shear: { modulusMpa: shear } }),
      ...(params.poisson === undefined ? {} : { poisson: params.poisson }),
      source: cleanSource(params.source),
    };
    const order = model.printCouponOrder ?? [];
    const next = {
      ...model,
      printCoupons: { ...model.printCoupons, [params.id]: coupon },
      printCouponOrder: known ? order : [...order, params.id],
    };
    return changed(
      { ...doc, analysis: next },
      `record_print_coupon: ${known ? 'replaced' : 'recorded'} '${params.id}' (${params.pattern}, infill ${params.infillDensity}, ${params.direction}): E = ${modulus} MPa` +
        `${uts === undefined ? '' : `, UTS = ${uts} MPa`}${shear === undefined ? '' : `, G_xz = ${shear} MPa`}` +
        `${params.poisson === undefined ? '' : `, nu_${params.poisson.pair} = ${params.poisson.value}`}; ${couponsOf(next, params.pattern, params.direction).length} coupon(s) of that pattern and direction.` +
        `${users.measured.length === 0 ? '' : ` Its measured values feed the deck constants of ${users.measured.join(', ')}: their results are stale, re-solve (a coupon at another pattern or density is refused at the next deck).`}`,
      [params.id],
    );
  },
});

/**
 * @affects nothing (read-only)
 * @invariant ordinary least squares of ln E = ln C + m ln density over the recorded coupons of the pattern and direction; exact for data that follow the law
 * @failure fewer than 2 coupons, or fewer than 2 distinct densities, of that pattern and direction -> FLL_PRINT_FIT_POINTS (rejected)
 */
export const fitPrintInfillExponent = defineCommand({
  name: 'fit_print_infill_exponent',
  annotations: { readOnly: true },
  description:
    'Fit the infill exponent m of E_core = C density^m (Gibson-Ashby form) to the coupons recorded with record_print_coupon for one infill pattern and one direction (xy or z), by least squares on ' +
    'ln E_core against ln density, where E_core = (E - f E_solid) / (1 - f) removes the skin share f of each coupon (it needs solidModulus, the 100 % infill coupon modulus of that direction). Needs at least 2 coupons at distinct densities (refused otherwise). Returns data { pattern, direction, couponIds, m, C (modulus extrapolated to density 1, MPa), ' +
    'points, rmsLogResidual, maxRelativeResidual, rSquared, residuals[] { couponId, density, modulusMpa, coreModulusMpa, fittedCoreMpa }, warning }. Two points determine the fit exactly (residual 0): ' +
    'a residual says nothing then, record more densities. Pass the result to set_print_idealization with infillExponent { fitDirection } (it refits from the same coupons) or give m with its source. Read-only.',
  params: z.object({
    pattern: z.enum(PRINT_PATTERNS).describe('Infill pattern whose coupons are fitted.'),
    direction: z.enum(['xy', 'z']).describe('Coupon direction to fit: xy (in the build plane) or z (along the build direction).'),
    solidModulus: quantitySchema.describe(
      'Modulus of the solid (100 % infill) coupon of that direction, e.g. { value: 2000, unit: "MPa" }: the skin of each coupon is taken at this modulus.',
    ),
  }),
  run: (doc, { pattern, direction, solidModulus }): CommandResult => {
    const solid = toMpa(solidModulus, 'solidModulus');
    if (typeof solid === 'string') return refuseFll(doc, 'fit_print_infill_exponent', 'FLL_PRINT_PARAM', solid, [], ['solidModulus']);
    const fitted = fitCoupons(analysisOf(doc), pattern, direction, solid);
    if (typeof fitted === 'string') return refuseFll(doc, 'fit_print_infill_exponent', 'FLL_PRINT_FIT_POINTS', fitted, [], ['pattern']);
    const { fit, couponIds } = fitted;
    const coupons = couponsOf(analysisOf(doc), pattern, direction);
    const exactFromTwo = fit.points === 2;
    return report(
      doc,
      `fit_print_infill_exponent: ${pattern} ${direction}: m = ${fit.m.toPrecision(6)}, C = ${fit.C.toPrecision(6)} MPa from ${fit.points} coupons (${couponIds.join(', ')}); rms ln residual ${fit.rmsLogResidual.toExponential(2)}, max relative residual ${fit.maxRelativeResidual.toExponential(2)}.`,
      {
        pattern,
        direction,
        couponIds,
        m: fit.m,
        C: fit.C,
        points: fit.points,
        rmsLogResidual: fit.rmsLogResidual,
        maxRelativeResidual: fit.maxRelativeResidual,
        rSquared: fit.rSquared,
        residuals: coupons.map((coupon) => ({
          couponId: coupon.id,
          density: coupon.infillDensity,
          modulusMpa: coupon.modulusMpa,
          coreModulusMpa: coreModulus(coupon, solid),
          fittedCoreMpa: fit.C * pow(coupon.infillDensity, fit.m),
        })),
        warning: exactFromTwo ? 'two coupons fix m and C exactly: the zero residual is not evidence of the power law' : null,
      },
    );
  },
});
