import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { fileSlug } from '../../../../building/model';
import { writeCis2, CIS2_SCHEMA } from '../steel/cis2Write';
import { mappedNames } from '../steel/steelNames';
import { cachedCis2 } from '../steel/steelParse';
import { runSteelExport, steelExportParams, type SteelAdapter } from '../steel/steelExport';
import { verifyCis2 } from '../steel/steelVerify';

const count = (values: readonly string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const value of [...values].sort()) counts[value] = Object.hasOwn(counts, value) ? (counts[value] as number) + 1 : 1;
  return counts;
};

/**
 * @affects none; data = { filename, step, sha256, schema, memberCount, sections, grades, cardinalPoint (shared by every member, else 5), cardinalPoints (count per cardinal point), unitsLength, selfCheck, findings, forced, forceReason?, reviewRequired, entityChain }
 * @invariant byte-identical for the same document, profile, tables and timestamp; the entity chain is grade C (LPM6 names unconfirmed, data.entityChain says so); a forced export lists the forced rules in data.forcedRules
 * @failure no profile -> S3D_PROFILE_MISSING; no member in scope -> S3D_STL_NONE; unknown memberIds -> S3D_PARAM_INVALID; unknown scope -> DAT_HIERARCHY_UNKNOWN; error findings -> S3D_EXPORT_BLOCKED; force without reason -> S3D_FORCE_REASON_MISSING; L0 / L4 failure -> S3D_SELFCHECK_FAILED (nothing returned); export-controlled content -> MAT_EXPORT_CONTROLLED
 */
/** The cardinal point every member is written with, 5 when they differ (or there is none). */
const sharedCardinal = (members: ReadonlyArray<{ readonly cardinalPoint: number }>): number => {
  const points = [...new Set(members.map((member) => member.cardinalPoint))];
  return points.length === 1 ? (points[0] as number) : 5;
};

export const exportCis2 = defineCommand({
  name: 'export_cis2',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export the steel members (add_steel_member) as a CIS/2 LPM6 design-model STEP file (ISO 10303-21, FILE_SCHEMA STRUCTURAL_FRAME_SCHEMA) for Smart 3D File > Import > Structure, Tekla, SDS2 and RISA. ' +
    'Needs a Smart 3D profile (set_s3d_profile) and the section / material / member_type tables (import_s3d_mapping): section, grade and member type are written with their mapped Smart 3D names. ' +
    'Per member: a design part, a linear structural member with axis start / end in plant coordinates (profile origin offset and rotation applied; unit = profile length unit, mm by default), ' +
    'the orientation vector (the IFC RefDirection of the same member), the cardinal point of the member (default 5 = centre of the section bounding box; the axis start / end runs through it) and a stable GUID (a mirrored member is flagged by S3D_STL_MIRRORED). Instance numbers and bytes are deterministic. ' +
    'The same rules as check_s3d_export (route steel, layers L1-L3) run first: error findings (e.g. S3D_STL_SECTION_UNMAPPED) refuse with S3D_EXPORT_BLOCKED and data.ruleIds; force + forceReason writes anyway ' +
    '(forced and reviewRequired are set). The written text is re-read and compared with the model (L0 / L4): a failure refuses with S3D_SELFCHECK_FAILED and returns nothing. ' +
    'The CIS/2 entity names are grade C (not confirmed against the LPM6 EXPRESS schema): data.entityChain says so. Returns data = { filename, step (file text), sha256, schema, memberCount, sections, grades, cardinalPoint (shared by every member, else 5), cardinalPoints (count per cardinal point), unitsLength, selfCheck, findings, forced, reviewRequired }.',
  params: z.object({
    ...steelExportParams,
    view: z.enum(['design']).optional().describe('CIS/2 model view: only "design" (design parts and linear members) is written.'),
    fileName: z
      .string()
      .optional()
      .describe('File name written in the STEP header and returned as filename. Default "<project>.cis2.stp".'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const adapter: SteelAdapter = {
      command: 'export_cis2',
      format: 'cis2',
      write: writeCis2,
      verify: verifyCis2,
      fileName: (project) => params.fileName ?? `${fileSlug(project, 'llull')}.cis2.stp`,
    };
    const outcome = runSteelExport(doc, ctx, adapter, params);
    if (!outcome.ok) return outcome.result;
    const { members, text, header, selfCheck, findings, forced, forcedRules, reviewRequired } = outcome;
    const read = cachedCis2(text);
    const mapped = members.map((member) => mappedNames(doc.plant?.s3d ?? null, member));
    const sections = count(mapped.map((entry) => entry.section));
    const data = {
      filename: header.fileName,
      step: text,
      sha256: sha256Hex(text),
      schema: CIS2_SCHEMA,
      memberCount: members.length,
      sections,
      grades: count(mapped.map((entry) => entry.grade)),
      cardinalPoint: sharedCardinal(members),
      cardinalPoints: count(members.map((member) => String(member.cardinalPoint))),
      unitsLength: header.lengthUnit,
      selfCheck: {
        ok: selfCheck.parseError === null && selfCheck.mismatches.length === 0 && selfCheck.stable,
        members: read.members.length,
        unresolvedRefs: read.unresolvedRefs,
      },
      findings,
      forced,
      ...(forced ? { forceReason: params.forceReason?.trim() ?? '', forcedRules } : {}),
      reviewRequired,
      entityChain: 'grade C: entity names follow the authored skeleton, not confirmed against the CIS/2 LPM6 EXPRESS schema (OQ-S3D-04)',
    };
    const kinds = Object.entries(sections)
      .map(([name, n]) => `${name} x${n}`)
      .join(', ');
    return report(
      doc,
      `export_cis2: wrote ${members.length} member(s) (${kinds}) as CIS/2 design model ${data.filename}, cardinal point ${data.cardinalPoint === 5 && data.cardinalPoints['5'] !== members.length ? 'mixed (see data.cardinalPoints)' : data.cardinalPoint}, unit ${header.lengthUnit}; self-check ${data.selfCheck.ok ? 'ok' : 'failed'}${forced ? `; FORCED past ${forcedRules.map((rule) => `${rule.ruleId} x${rule.count}`).join(', ')}` : ''}${reviewRequired ? '; review required' : ''}.`,
      data,
    );
  },
});
