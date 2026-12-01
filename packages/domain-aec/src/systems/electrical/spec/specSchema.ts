/** Schema of a containment spec (ELC §2 spec/): the file `import_containment_spec` reads and the shape the slice validator checks. */

import { z } from '@core/commands/schema';
import { CONTAINMENT_TYPES, FITTING_KINDS, type ContainmentSpec } from '../model';

const positive = z.number().positive().finite();

export const conduitSizeSchema = z
  .object({ size: z.string().min(1), innerDiameterMm: positive, outerDiameterMm: positive.optional(), bendRadiusMm: positive.optional() })
  .strict();

const specObject = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dot, underscore, hyphen'),
    title: z.string().optional(),
    types: z.array(z.enum(CONTAINMENT_TYPES)).min(1),
    widthsMm: z.array(positive).default([]),
    loadingDepthMm: positive.optional(),
    heightMm: positive.optional(),
    conduitSizes: z.array(conduitSizeSchema).default([]),
    horizontalBendRadiusMm: positive.optional(),
    verticalBendRadiusMm: positive.optional(),
    fittings: z.array(z.enum(FITTING_KINDS)).default(['bend']),
    reducerLengthMm: positive.optional(),
    fillLimit: z.number().gt(0).max(1).optional(),
    fillLimitSource: z.string().min(1).optional(),
    status: z.enum(['draft', 'approved']).default('draft'),
    approvalReason: z.string().optional(),
  })
  .strict();

/** Cross-field rules shared by import and slice validation. */
function crossIssues(spec: z.infer<typeof specObject>, ctx: z.RefinementCtx): void {
  const tray = spec.types.some((type) => type !== 'conduit');
  if (tray && (spec.widthsMm.length === 0 || spec.loadingDepthMm === undefined))
    ctx.addIssue({ code: 'custom', path: ['widthsMm'], message: 'tray / basket / trunking types need widthsMm and loadingDepthMm' });
  if (spec.types.includes('conduit') && spec.conduitSizes.length === 0)
    ctx.addIssue({ code: 'custom', path: ['conduitSizes'], message: 'the conduit type needs conduitSizes' });
  if (spec.fillLimit !== undefined && spec.fillLimitSource === undefined)
    ctx.addIssue({ code: 'custom', path: ['fillLimitSource'], message: 'a fillLimit needs its source (project data, standard clause)' });
}

export const containmentSpecSchema = specObject.superRefine(crossIssues);

/** The spec as the slice stores it, or the issue paths and messages. */
export function parseSpec(
  raw: unknown,
): { readonly ok: true; readonly spec: ContainmentSpec } | { readonly ok: false; readonly issues: string[] } {
  const parsed = containmentSpecSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`) };
  const { types, ...rest } = parsed.data;
  return { ok: true, spec: { ...stripUndefined(rest), types } as ContainmentSpec };
}

function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
