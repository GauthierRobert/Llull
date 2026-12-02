/** Schema of an HVAC spec (HVC §2 spec/, TR-S3P-02): the object `import_hvac_spec` reads and the shape the slice validator checks. */

import { z } from '@core/commands/schema';
import { COVERING_KINDS, DUCT_SHAPES, FITTING_TYPES, type HvacSpec } from '../model';

const positive = z.number().positive().finite();

export const fittingSchema = z
  .object({
    type: z.enum(FITTING_TYPES),
    shape: z.enum([...DUCT_SHAPES, 'any']).default('any'),
    radiusFactor: positive.optional(),
    vanes: z.boolean().optional(),
    lossCoefficient: z.number().nonnegative().finite().optional(),
    source: z.string().min(1).optional(),
    velocityReference: z.enum(['upstream', 'branch']).optional(),
  })
  .strict();

export const coveringSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dot, underscore, hyphen'),
    kind: z.enum(COVERING_KINDS),
    material: z.string().min(1),
    thicknessMm: positive,
    roughnessMm: positive.optional(),
    source: z.string().min(1).optional(),
  })
  .strict();

export const hvacSpecObject = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dot, underscore, hyphen'),
    title: z.string().optional(),
    shapes: z.array(z.enum(DUCT_SHAPES)).min(1),
    roundSizesMm: z.array(positive).default([]),
    rectWidthsMm: z.array(positive).default([]),
    rectDepthsMm: z.array(positive).default([]),
    flatOvalSizes: z.array(z.object({ majorMm: positive, minorMm: positive }).strict()).default([]),
    gauges: z.array(z.object({ maxSizeMm: positive, thicknessMm: positive, label: z.string().optional() }).strict()).default([]),
    roughnessMm: positive,
    aspectRatioMax: z.number().min(1).finite().optional(),
    maxVelocityMs: positive.optional(),
    maxVelocitySource: z.string().min(1).optional(),
    materials: z.array(z.string()).default([]),
    coverings: z.array(coveringSchema).optional(),
    fittings: z.array(fittingSchema).default([]),
    status: z.enum(['draft', 'approved']).default('draft'),
    approvalReason: z.string().optional(),
  })
  .strict();

function crossIssues(spec: z.infer<typeof hvacSpecObject>, ctx: z.RefinementCtx): void {
  if (spec.shapes.includes('round') && spec.roundSizesMm.length === 0)
    ctx.addIssue({ code: 'custom', path: ['roundSizesMm'], message: 'the round shape needs roundSizesMm' });
  if (spec.shapes.includes('rect') && (spec.rectWidthsMm.length === 0 || spec.rectDepthsMm.length === 0))
    ctx.addIssue({ code: 'custom', path: ['rectWidthsMm'], message: 'the rect shape needs rectWidthsMm and rectDepthsMm' });
  if (spec.shapes.includes('flat_oval') && spec.flatOvalSizes.length === 0)
    ctx.addIssue({ code: 'custom', path: ['flatOvalSizes'], message: 'the flat_oval shape needs flatOvalSizes' });
  if (spec.flatOvalSizes.some((size) => !(size.majorMm > size.minorMm)))
    ctx.addIssue({ code: 'custom', path: ['flatOvalSizes'], message: 'a flat oval has majorMm > minorMm' });
  const ids = (spec.coverings ?? []).map((covering) => covering.id);
  if (new Set(ids).size !== ids.length)
    ctx.addIssue({ code: 'custom', path: ['coverings'], message: 'covering ids are unique within a spec' });
  if ((spec.coverings ?? []).some((covering) => covering.roughnessMm !== undefined && covering.kind !== 'lining'))
    ctx.addIssue({ code: 'custom', path: ['coverings'], message: 'roughnessMm belongs to a lining row (insulation is outside the air)' });
  if (spec.maxVelocityMs !== undefined && spec.maxVelocitySource === undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['maxVelocitySource'],
      message: 'a maxVelocityMs needs its source (design basis, standard clause)',
    });
}

export const hvacSpecSchema = hvacSpecObject.superRefine(crossIssues);

const stripUndefined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/** The spec as the slice stores it (sizes sorted ascending, no undefined fields), or the issue paths and messages. */
export function parseHvacSpec(
  raw: unknown,
): { readonly ok: true; readonly spec: HvacSpec } | { readonly ok: false; readonly issues: string[] } {
  const parsed = hvacSpecSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`) };
  const data = parsed.data;
  const ascending = (values: readonly number[]): number[] => [...new Set(values)].sort((a, b) => a - b);
  return {
    ok: true,
    spec: stripUndefined({
      ...data,
      roundSizesMm: ascending(data.roundSizesMm),
      rectWidthsMm: ascending(data.rectWidthsMm),
      rectDepthsMm: ascending(data.rectDepthsMm),
      gauges: [...data.gauges].sort((a, b) => a.maxSizeMm - b.maxSizeMm).map((gauge) => stripUndefined(gauge)),
      fittings: data.fittings.map((fitting) => stripUndefined(fitting)),
      ...(data.coverings === undefined ? {} : { coverings: data.coverings.map((covering) => stripUndefined(covering)) }),
    }) as HvacSpec,
  };
}
