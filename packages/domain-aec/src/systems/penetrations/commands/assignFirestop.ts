/** `assign_firestop` (FR-SVC-16): the fire seal of a provision and the rating the host demands of it. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { getPenetrations, withPenetrations } from '../model';

/**
 * @affects systems.penetrations.provisions[ids].firestop (and requiredRatingMin when given)
 * @invariant check_penetrations reports SVC_FIRESTOP_RATING when a provision with requiredRatingMin has no firestop or one rated lower; all-or-nothing
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown provision -> PEN_PROVISION_UNKNOWN; empty product or ratingMin <= 0 -> PEN_NO_RATING (nothing applied)
 */
export const assignFirestop = defineCommand({
  name: 'assign_firestop',
  description:
    'Assign a fire seal (firestop product and its rating in minutes) to provisions (request_provision). requiredRatingMin, when given, records the rating the host demands of the penetration seal (e.g. 120 for a two-hour wall); check_penetrations then reports SVC_FIRESTOP_RATING for a provision with a required rating and no seal, or a seal rated lower. ' +
    'Nothing is applied unless every id exists. Mm documents only.',
  params: z.object({
    provisionIds: z.array(z.string()).min(1).max(10000).describe('Provision ids.'),
    product: z.string().min(1).max(100).describe('Firestop product / system name, e.g. "Intumescent collar FS-120".'),
    ratingMin: z.number().finite().positive().max(1000).describe('Fire resistance of the seal, minutes.'),
    requiredRatingMin: z
      .number()
      .finite()
      .positive()
      .max(1000)
      .describe('Fire resistance the host demands, minutes (stored on the provisions).')
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'assign_firestop', code, message, ids, ['provisionIds']);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getPenetrations(doc);
    const unknown = params.provisionIds.filter((id) => own(slice.provisions, id) === undefined);
    if (unknown.length > 0) return fail('PEN_PROVISION_UNKNOWN', `no provision ${unknown.join(', ')}`, unknown);
    const ids = [...new Set(params.provisionIds)];
    const provisions = { ...slice.provisions };
    for (const id of ids) {
      const provision = provisions[id];
      if (provision === undefined) continue;
      provisions[id] = {
        ...provision,
        firestop: { product: params.product, ratingMin: params.ratingMin },
        ...(params.requiredRatingMin === undefined ? {} : { requiredRatingMin: params.requiredRatingMin }),
      };
    }
    return {
      document: withPenetrations(doc, { ...slice, provisions }),
      summary: `Assigned firestop ${params.product} (${params.ratingMin} min) to ${ids.length} provision(s) (${ids.join(', ')}).`,
      affected: ids,
    };
  },
});
