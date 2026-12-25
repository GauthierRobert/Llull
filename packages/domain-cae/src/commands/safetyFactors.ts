/** set_safety_factors: the required safety factors of an existing analysis (create_analysis states them at creation). */

import { defineCommand, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { caseOf, withCase } from '../shared/access';
import { refuseCode } from '../shared/codes';
import { analysisIdSchema, factorSchema, factorsSchema } from '../shared/schemas';
import { factorRefusal, factorsOf } from './analysisCreate';

/**
 * @affects doc.analysis.cases[analysisId].factors (part of the analysis input hash: a recorded mesh stays valid, results become stale)
 * @invariant replaces all the factors of the case, extra ones included
 * @failure unknown analysis -> FEA_ANALYSIS_NOT_FOUND; neither or both of factor / factors, or a value < 1 -> FEA_FACTOR_INVALID (unchanged doc)
 */
export const setSafetyFactors = defineCommand({
  name: 'set_safety_factors',
  description:
    'Change the required safety factors of an existing analysis: factor = one number for both checks, or factors { ultimate, yield, extra }. ' +
    'compute_margins compares the stresses with them. Replaces the factors given to create_analysis; recorded results are stale until re-solved.',
  annotations: { idempotent: true },
  params: z.object({
    analysisId: analysisIdSchema,
    factors: factorsSchema.optional().describe('Separate factors for breaking (ultimate) and bending for good (yield); state both.'),
    factor: factorSchema.optional(),
  }),
  run: (doc, { analysisId, factors, factor }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[]): CommandResult =>
      refuseCode(doc, 'set_safety_factors', code, message, [analysisId], paths);
    const found = caseOf(doc, analysisId);
    if (found === undefined) return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, ['analysisId']);
    if (factor === undefined && factors === undefined)
      return fail('FEA_FACTOR_INVALID', 'give factor (one number) or factors { ultimate, yield }', ['factor']);
    const refused = factorRefusal({ factor, factors });
    if (refused !== null) return fail(refused.code, refused.message, refused.paths);
    const next = factorsOf({ factor, factors });
    return changed(
      withCase(doc, { ...found, factors: next }),
      `set_safety_factors: '${analysisId}' requires ultimate ${next.ultimate}, yield ${next.yield}` +
        `${next.extra.length > 0 ? `, ${next.extra.length} extra` : ''}.`,
      [analysisId],
    );
  },
});
