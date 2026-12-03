/** `import_containment_spec` and `approve_containment_spec` (ELC §4): the spec store with draft -> approved status. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from '../codes';
import { getElectrical, withElectrical } from '../model';
import { parseSpec } from './specSchema';

/**
 * @affects systems.electrical.specs[spec.id]
 * @invariant a spec is data: limits (fillLimit with fillLimitSource), sizes, bend radii; no value is defaulted; status draft unless the file says approved
 * @failure malformed spec -> ELC_SPEC_INVALID (paths name the fields); same id with other content and no replace -> ELC_SPEC_INVALID
 */
export const importContainmentSpec = defineCommand({
  name: 'import_containment_spec',
  description:
    'Store a cable containment spec (trays, ladders, baskets, trunking, conduit, duct banks) in the document. spec = { id, types: ["ladder"|"tray"|"basket"|"trunking"|"conduit"|"duct_bank"|"reservation"], ' +
    'ductBanks?: [{ name, rows, columns, conduitSize (a conduitSizes size), pitchMm (centre to centre, at least the conduit outside diameter), coverMm (concrete all round) }] (duct_bank; 2 to 144 ways), ' +
    'widthsMm: [150, 300 ...] and loadingDepthMm (tray / basket / trunking), heightMm?, conduitSizes: [{ size: "1", innerDiameterMm, outerDiameterMm?, bendRadiusMm? }] (conduit), ' +
    'horizontalBendRadiusMm, verticalBendRadiusMm (a turn needs them), fittings?: ["bend"], fillLimit?: 0..1 with fillLimitSource (the tray fill limit is project data: without it ' +
    'check_electrical reports ELC_SPEC_UNVERIFIED instead of guessing), status?: "draft"|"approved" }. Unknown fields are refused. Next: approve_containment_spec, route_containment.',
  params: z.object({
    spec: z.record(z.string(), z.unknown()).describe('The containment spec object (fields in the description; all lengths in mm).'),
    replace: z
      .boolean()
      .describe('Overwrite a spec with the same id but different content (runs of it are re-derived). Default false.')
      .optional(),
  }),
  run: (doc, { spec: raw, replace = false }): CommandResult => {
    const parsed = parseSpec(raw);
    if (!parsed.ok)
      return refuse(
        doc,
        'import_containment_spec',
        'ELC_SPEC_INVALID',
        parsed.issues.join('; '),
        [],
        parsed.issues.map((issue) => issue.split(':')[0] as string),
      );
    const { spec } = parsed;
    const electrical = getElectrical(doc);
    const existing = electrical.specs[spec.id];
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(spec))
      return noop(doc, `Spec ${spec.id} is already imported with the same content.`);
    if (existing !== undefined && !replace)
      return refuse(
        doc,
        'import_containment_spec',
        'ELC_SPEC_INVALID',
        `spec ${spec.id} exists with other content (pass replace: true)`,
        [spec.id],
        ['spec.id'],
      );
    const next = withElectrical(doc, {
      ...electrical,
      specs: { ...electrical.specs, [spec.id]: spec },
      specOrder: existing === undefined ? [...electrical.specOrder, spec.id] : electrical.specOrder,
    });
    return {
      document: next,
      summary: `Imported containment spec ${spec.id} (${spec.types.join(', ')}; ${spec.widthsMm.length} width(s), ${spec.conduitSizes.length} conduit size(s); fill limit ${spec.fillLimit ?? 'none'}; ${spec.status}).`,
      affected: [spec.id],
    };
  },
});

/**
 * @affects systems.electrical.specs[specId].status
 * @failure unknown spec -> ELC_SPEC_UNKNOWN; empty reason -> ELC_SPEC_INVALID; already approved -> no-op
 */
export const approveContainmentSpec = defineCommand({
  name: 'approve_containment_spec',
  description:
    'Mark a containment spec approved (a draft spec still routes, but check_electrical reports ELC_SPEC_UNVERIFIED for its runs). The reason is recorded.',
  params: z.object({
    specId: z.string().describe('Id of the spec (import_containment_spec).'),
    reason: z.string().describe('Why the spec is approved (reviewer, document, date); required and recorded.'),
  }),
  run: (doc, { specId, reason }): CommandResult => {
    const electrical = getElectrical(doc);
    const spec = electrical.specs[specId];
    if (spec === undefined) return refuse(doc, 'approve_containment_spec', 'ELC_SPEC_UNKNOWN', `no spec ${specId}`, [specId]);
    if (reason.trim() === '')
      return refuse(doc, 'approve_containment_spec', 'ELC_SPEC_INVALID', 'a reason is required', [specId], ['reason']);
    if (spec.status === 'approved') return noop(doc, `Spec ${specId} is already approved.`);
    const approved = { ...spec, status: 'approved' as const, approvalReason: reason.trim() };
    return {
      document: withElectrical(doc, { ...electrical, specs: { ...electrical.specs, [specId]: approved } }),
      summary: `Approved containment spec ${specId}: ${reason.trim()}.`,
      affected: [specId],
    };
  },
});
