/** Schema of a containment spec (ELC §2 spec/): the file `import_containment_spec` reads and the shape the slice validator checks. */

import { z } from '@core/commands/schema';
import { CONTAINMENT_TYPES, FITTING_KINDS, MAX_DUCT_BANK_WAYS, type ContainmentSpec } from '../model';

const positive = z.number().positive().finite();

export const conduitSizeSchema = z
  .object({ size: z.string().min(1), innerDiameterMm: positive, outerDiameterMm: positive.optional(), bendRadiusMm: positive.optional() })
  .strict();

const ductBankSchema = z
  .object({
    name: z.string().min(1),
    rows: z.number().int().min(1).max(MAX_DUCT_BANK_WAYS),
    columns: z.number().int().min(1).max(MAX_DUCT_BANK_WAYS),
    conduitSize: z.string().min(1),
    pitchMm: positive,
    coverMm: positive,
  })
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
    ductBanks: z.array(ductBankSchema).max(MAX_DUCT_BANK_WAYS).optional(),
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
  const tray = spec.types.some((type) => type !== 'conduit' && type !== 'duct_bank' && type !== 'reservation');
  if (tray && (spec.widthsMm.length === 0 || spec.loadingDepthMm === undefined))
    ctx.addIssue({ code: 'custom', path: ['widthsMm'], message: 'tray / basket / trunking types need widthsMm and loadingDepthMm' });
  if (spec.types.includes('conduit') && spec.conduitSizes.length === 0)
    ctx.addIssue({ code: 'custom', path: ['conduitSizes'], message: 'the conduit type needs conduitSizes' });
  if (spec.types.includes('duct_bank') && (spec.ductBanks ?? []).length === 0)
    ctx.addIssue({
      code: 'custom',
      path: ['ductBanks'],
      message: 'the duct_bank type needs ductBanks (rows, columns, conduitSize, pitchMm, coverMm)',
    });
  const names = new Set<string>();
  for (const [k, bank] of (spec.ductBanks ?? []).entries()) {
    const conduit = spec.conduitSizes.find((size) => size.size === bank.conduitSize);
    if (names.has(bank.name)) ctx.addIssue({ code: 'custom', path: ['ductBanks', k, 'name'], message: `duplicate duct bank ${bank.name}` });
    names.add(bank.name);
    if (conduit === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['ductBanks', k, 'conduitSize'],
        message: `conduit size ${bank.conduitSize} is not in conduitSizes`,
      });
    else if (bank.pitchMm < (conduit.outerDiameterMm ?? conduit.innerDiameterMm))
      ctx.addIssue({
        code: 'custom',
        path: ['ductBanks', k, 'pitchMm'],
        message: 'the pitch is below the conduit outside diameter: conduits would overlap',
      });
    if (bank.rows * bank.columns < 2 || bank.rows * bank.columns > MAX_DUCT_BANK_WAYS)
      ctx.addIssue({
        code: 'custom',
        path: ['ductBanks', k, 'rows'],
        message: `a duct bank has 2 to ${MAX_DUCT_BANK_WAYS} ways (rows x columns)`,
      });
  }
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
