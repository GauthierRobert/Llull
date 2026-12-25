/** zod building blocks shared by the analysis set-up commands (and the thermal / thermo-mechanical lanes). */

import { z } from '@core/commands/schema';
import { STEP_KEY_MAX } from '@lib/replaySurvivors';

export const quantitySchema = z.object({
  value: z.number().describe('Numeric value.'),
  unit: z.string().describe("Unit text of the 08 grammar, e.g. 'degC', 'K', 'W/(m^2*K)', 'W'."),
});

export const analysisIdSchema = z.string().describe('Id of the analysis (affected[0] of create_analysis, e.g. an-1.1).');

/** The stored `stepKey` of a signed record (`@lib/replaySurvivors`, SIG-REPLAY): the key of the feature step that wrote it. */
export const stepKeySchema = z.string().min(1).max(STEP_KEY_MAX);

export const factorsSchema = z.object({
  ultimate: z.number().describe('Ultimate factor on limit loads (14 CFR 25.303 uses 1.5). Must be >= 1.'),
  yield: z.number().describe('Yield factor (1.0 = no detrimental permanent deformation at limit). Must be >= 1.'),
  extra: z
    .array(
      z.object({
        name: z.string().describe('Name of the additional factor, e.g. "fitting factor".'),
        value: z.number().describe('Factor value, >= 1.'),
        justification: z.string().describe('Mandatory reason / source of the factor.'),
      }),
    )
    .optional()
    .describe('Additional multiplicative factors, each with a justification.'),
});

export const factorSchema = z
  .number()
  .describe(
    'Shorthand for the user-stated safety factor: ONE number >= 1 applied to both ultimate and yield (e.g. 2 for "SF 2"). Use factors instead for different values or extra factors; giving both is refused.',
  );
