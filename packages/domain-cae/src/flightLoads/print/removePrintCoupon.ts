/** remove_print_coupon: take a recorded printed coupon out of the document unless a printed idealization still derives from it (14 FLL-M3). */

import { changed } from '@core/commands/noop';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { AnalysisModel } from '@core/model/analysis';
import type { PrintCoupon } from '@core/model/printIdealization';
import { analysisOf } from '../../shared/access';
import { refuseFll } from '../codes';
import { measuredIds } from './measured';

/**
 * `analysisId/entityId` of every printed part that depends on `coupon`: it names the coupon in `measured`, or its exponent was fitted from it
 * (a fit stored before `couponIds` existed counts for every coupon of its infill pattern).
 */
function couponUsers(model: AnalysisModel, coupon: PrintCoupon): string[] {
  return Object.entries(model.cases).flatMap(([analysisId, analysisCase]) =>
    Object.entries(analysisCase.printed ?? {}).flatMap(([entityId, print]) => {
      const { exponent } = print;
      const fitted =
        exponent.basis === 'fit' &&
        (exponent.couponIds === undefined ? print.infill.pattern === coupon.pattern : exponent.couponIds.includes(coupon.id));
      return fitted || measuredIds(print.measured).includes(coupon.id) ? [`${analysisId}/${entityId}`] : [];
    }),
  );
}

/**
 * @affects doc.analysis.printCoupons[id] and printCouponOrder (one coupon removed; affected: [id]); no analysis case changes
 * @invariant a coupon that a printed idealization still depends on (a fitted exponent built from it, or a measured shear / Poisson id) is never removed: the dependent idealization would silently keep a value with no recorded source
 * @failure unknown id -> FLL_PRINT_COUPON_NOT_FOUND; coupon in use -> FLL_PRINT_COUPON_IN_USE, the message lists the dependent parts (rejections, unchanged document)
 */
export const removePrintCoupon = defineCommand({
  name: 'remove_print_coupon',
  description:
    'Remove a coupon recorded with record_print_coupon (14 FLL). Refused while a printed idealization depends on it: its infill exponent was fitted from it (infillExponent { fitDirection }), ' +
    'or set_print_idealization names it in measured { shearXy, shearXz, poissonXy, poissonXz }. The refusal lists the dependent "analysisId/entityId" parts: clear them with set_print_idealization { clear: true } ' +
    'or set them again with a given exponent / other coupons, then remove. Unknown ids are refused. Nothing else changes; the removed coupon is not recoverable except by recording it again.',
  params: z.object({ id: z.string().min(1).describe('Id of the recorded coupon to remove (see record_print_coupon).') }),
  run: (doc, { id }): CommandResult => {
    const model = analysisOf(doc);
    const coupon = Object.hasOwn(model.printCoupons ?? {}, id) ? model.printCoupons?.[id] : undefined;
    if (coupon === undefined)
      return refuseFll(doc, 'remove_print_coupon', 'FLL_PRINT_COUPON_NOT_FOUND', `no recorded print coupon '${id}'`, [], ['id']);
    const users = couponUsers(model, coupon);
    if (users.length > 0)
      return refuseFll(
        doc,
        'remove_print_coupon',
        'FLL_PRINT_COUPON_IN_USE',
        `coupon '${id}' is still used by the printed idealization of ${users.join(', ')}`,
        [id],
        ['id'],
      );
    const rest = Object.fromEntries(Object.entries(model.printCoupons ?? {}).filter(([key]) => key !== id));
    return changed(
      { ...doc, analysis: { ...model, printCoupons: rest, printCouponOrder: (model.printCouponOrder ?? []).filter((key) => key !== id) } },
      `remove_print_coupon: removed '${id}' (${coupon.pattern}, infill ${coupon.infillDensity}, ${coupon.direction}); ${Object.keys(rest).length} coupon(s) left.`,
      [id],
    );
  },
});
