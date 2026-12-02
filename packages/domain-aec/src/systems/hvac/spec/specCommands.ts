/** `import_hvac_spec`, `create_hvac_spec`, `approve_hvac_spec` (HVC §4, FR-S3P-01): the HVAC spec store with draft -> approved status. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from '../codes';
import { coveringProblem } from '../flow/covering';
import { getHvac, withHvac, type HvacSpec } from '../model';
import { parseHvacSpec } from './specSchema';

const SPEC_FIELDS =
  'spec = { id, shapes: ["round"|"rect"|"flat_oval"], roundSizesMm, rectWidthsMm + rectDepthsMm, flatOvalSizes: [{ majorMm, minorMm }], ' +
  'gauges?: [{ maxSizeMm, thicknessMm, label? }] (sheet by largest dimension), roughnessMm (wall roughness, galvanised 0.09), aspectRatioMax?, ' +
  'maxVelocityMs? with maxVelocitySource, materials?, coverings?: [{ id, kind: "insulation"|"lining", material, thicknessMm, roughnessMm? (lining only: wall roughness of the lined duct), source? }] (rows set_duct_covering / route_duct refer to by id), fittings: [{ type: "elbow"|"elbow90"|"elbow45"|"tee"|"takeoff"|"transition"|"end_cap", shape: "round"|"rect"|"flat_oval"|"any", ' +
  'radiusFactor? (centreline radius / duct size; absent = mitred), vanes?, lossCoefficient? (C x velocity pressure; never defaulted), source?, velocityReference?: "upstream" (default) | "branch" (the C of a tee / take-off row refers to the branch duct velocity, as ASHRAE DFDB Cb) }], status?: "draft"|"approved" }';

function storeSpec(doc: CadDocument, command: string, raw: unknown, replace: boolean): CommandResult {
  const parsed = parseHvacSpec(raw);
  if (!parsed.ok)
    return refuse(
      doc,
      command,
      'HVC_SPEC_INVALID',
      parsed.issues.join('; '),
      [],
      parsed.issues.map((issue) => issue.split(':')[0] as string),
    );
  const { spec } = parsed;
  const hvac = getHvac(doc);
  const existing = own(hvac.specs, spec.id);
  if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(spec))
    return noop(doc, `HVAC spec ${spec.id} is already stored with the same content.`);
  if (existing !== undefined && !replace)
    return refuse(
      doc,
      command,
      'HVC_SPEC_INVALID',
      `spec ${spec.id} exists with other content (pass replace: true)`,
      [spec.id],
      ['spec.id'],
    );
  const orphaned = hvac.runOrder.flatMap((id) => {
    const run = own(hvac.runs, id);
    const problem = run === undefined || run.specId !== spec.id ? null : coveringProblem(run, spec, run.section);
    return problem === null || run === undefined ? [] : [`${run.id}: ${problem}`];
  });
  if (orphaned.length > 0)
    return refuse(
      doc,
      command,
      'HVC_COVERING_INVALID',
      `the new spec ${spec.id} breaks the covering of run(s) ${orphaned.join('; ')} (keep the row, or clear it with set_duct_covering first)`,
      [
        spec.id,
        ...hvac.runOrder.filter((id) => own(hvac.runs, id)?.specId === spec.id && orphaned.some((text) => text.startsWith(`${id}:`))),
      ],
      ['spec.coverings'],
    );
  const next = withHvac(doc, {
    ...hvac,
    specs: { ...hvac.specs, [spec.id]: spec },
    specOrder: existing === undefined ? [...hvac.specOrder, spec.id] : hvac.specOrder,
  });
  return {
    document: next,
    summary: `Stored HVAC spec ${spec.id} (${spec.shapes.join(', ')}; ${sizeCount(spec)} size(s), ${spec.fittings.length} fitting row(s)${spec.coverings === undefined ? '' : `, ${spec.coverings.length} covering row(s)`}, roughness ${spec.roughnessMm} mm; ${spec.status}).`,
    affected: [spec.id],
    data: { specId: spec.id, status: spec.status },
  };
}

const sizeCount = (spec: HvacSpec): number =>
  spec.roundSizesMm.length + spec.rectWidthsMm.length * spec.rectDepthsMm.length + spec.flatOvalSizes.length;

/**
 * @affects systems.hvac.specs[spec.id]; runs of a replaced spec are re-derived
 * @invariant a spec is data: sizes, gauges, roughness, fitting rows with loss coefficients and sources; no loss coefficient is defaulted
 * @failure malformed spec -> HVC_SPEC_INVALID (paths name the fields); a replace that removes / retypes a covering row a run uses, or makes its lining fill the duct -> HVC_COVERING_INVALID (nothing stored); same id with other content and no replace -> HVC_SPEC_INVALID
 */
export const importHvacSpec = defineCommand({
  name: 'import_hvac_spec',
  description: `Store an HVAC duct spec in the document (FR-S3P-01). ${SPEC_FIELDS}. Unknown fields are refused. Next: approve_hvac_spec, route_duct.`,
  params: z.object({
    spec: z.record(z.string(), z.unknown()).describe('The HVAC spec object (fields in the description; lengths in mm).'),
    replace: z
      .boolean()
      .describe('Overwrite a spec with the same id but different content (its runs are re-derived). Default false.')
      .optional(),
  }),
  run: (doc, { spec, replace = false }): CommandResult => storeSpec(doc, 'import_hvac_spec', spec, replace),
});

/**
 * @affects systems.hvac.specs[id]
 * @failure as import_hvac_spec
 */
export const createHvacSpec = defineCommand({
  name: 'create_hvac_spec',
  description:
    'Create an HVAC duct spec from fields (same content as import_hvac_spec, given as top-level params): id, shapes, size lists, roughnessMm, fittings, gauges, materials.',
  params: z.object({
    id: z.string().describe('Spec id (letters, digits, . _ -).'),
    shapes: z.array(z.string()).describe('Duct shapes the spec allows: "round", "rect", "flat_oval".'),
    roundSizesMm: z.array(z.number()).describe('Round diameters, mm.').optional(),
    rectWidthsMm: z.array(z.number()).describe('Rectangular widths, mm.').optional(),
    rectDepthsMm: z.array(z.number()).describe('Rectangular depths, mm.').optional(),
    flatOvalSizes: z.array(z.record(z.string(), z.unknown())).describe('Flat-oval sizes [{ majorMm, minorMm }].').optional(),
    gauges: z.array(z.record(z.string(), z.unknown())).describe('Sheet gauges [{ maxSizeMm, thicknessMm, label? }].').optional(),
    roughnessMm: z.number().describe('Absolute wall roughness, mm.'),
    aspectRatioMax: z.number().describe('Largest rectangular aspect ratio the spec allows.').optional(),
    maxVelocityMs: z.number().describe('Velocity limit, m/s (needs maxVelocitySource).').optional(),
    maxVelocitySource: z.string().describe('Source of maxVelocityMs.').optional(),
    materials: z.array(z.string()).describe('Materials (galvanised steel, ...).').optional(),
    fittings: z.array(z.record(z.string(), z.unknown())).describe('Fitting rows (see import_hvac_spec).').optional(),
    coverings: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Insulation / lining rows [{ id, kind: "insulation"|"lining", material, thicknessMm, roughnessMm? (lining), source? }].')
      .optional(),
    status: z.enum(['draft', 'approved']).describe('Spec status; default draft.').optional(),
    replace: z.boolean().describe('Overwrite a spec with the same id. Default false.').optional(),
  }),
  run: (doc, { replace = false, ...fields }): CommandResult =>
    storeSpec(doc, 'create_hvac_spec', Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), replace),
});

/**
 * @affects systems.hvac.specs[specId].status
 * @failure unknown spec -> HVC_SPEC_UNKNOWN; empty reason -> HVC_SPEC_INVALID; already approved -> no-op
 */
export const approveHvacSpec = defineCommand({
  name: 'approve_hvac_spec',
  description:
    'Mark an HVAC spec approved (a draft spec still routes, but check_hvac reports HVC_SPEC_UNVERIFIED for its runs). The reason is recorded.',
  params: z.object({
    specId: z.string().describe('Id of the spec.'),
    reason: z.string().describe('Why the spec is approved (reviewer, document, date); required and recorded.'),
  }),
  run: (doc, { specId, reason }): CommandResult => {
    const hvac = getHvac(doc);
    const spec = own(hvac.specs, specId);
    if (spec === undefined) return refuse(doc, 'approve_hvac_spec', 'HVC_SPEC_UNKNOWN', `no spec ${specId}`, [specId]);
    if (reason.trim() === '') return refuse(doc, 'approve_hvac_spec', 'HVC_SPEC_INVALID', 'a reason is required', [specId], ['reason']);
    if (spec.status === 'approved') return noop(doc, `HVAC spec ${specId} is already approved.`);
    return {
      document: withHvac(doc, {
        ...hvac,
        specs: { ...hvac.specs, [specId]: { ...spec, status: 'approved', approvalReason: reason.trim() } },
      }),
      summary: `Approved HVAC spec ${specId}: ${reason.trim()}.`,
      affected: [specId],
    };
  },
});
