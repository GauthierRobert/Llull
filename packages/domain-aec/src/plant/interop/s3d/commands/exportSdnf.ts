import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { fileSlug } from '../../../../building/model';
import { writeSdnf } from '../steel/sdnfWrite';
import { cachedSdnf } from '../steel/steelParse';
import { runSteelExport, steelExportParams, type SteelAdapter } from '../steel/steelExport';
import { verifySdnf } from '../steel/steelVerify';

/**
 * @affects none; data = { filename, text, sha256, version, packets, memberCount, plateCount, maxLineLength, unit, selfCheck, findings, forced, reviewRequired, fieldOrder }
 * @invariant byte-identical for the same document, profile, tables and timestamp; Packet 00 once first, header count = records, lines <= 132, rotation 0 with the orientation vector; the field order is grade B / C and unconfirmed (data.fieldOrder says so)
 * @failure no profile -> S3D_PROFILE_MISSING; no member in scope -> S3D_STL_NONE; unknown memberIds -> S3D_PARAM_INVALID; unknown scope -> DAT_HIERARCHY_UNKNOWN; error findings -> S3D_EXPORT_BLOCKED; force without reason -> S3D_FORCE_REASON_MISSING; L0 / L4 failure -> S3D_SELFCHECK_FAILED (nothing returned); export-controlled content -> MAT_EXPORT_CONTROLLED
 */
export const exportSdnf = defineCommand({
  name: 'export_sdnf',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export the steel members (add_steel_member) as an SDNF 3.0 text file for AVEVA E3D / PDMS, Tekla, Bentley and SDS2 (Smart 3D reads CIS/2: use export_cis2 for it). ' +
    'Packet 00 (title) once first, then Packet 10 (linear members) with the length unit and the member count; per member: id, the cardinal point of the member (default 5), type, piece mark, mapped section and grade, ' +
    'section rotation 0, mirror X flag (a mirrored member) with the orientation vector (the IFC RefDirection of the same member), start and end in plant coordinates, cutbacks 0, offsets 0 and releases (pinned beam ends release the rotations). ' +
    'Needs a Smart 3D profile and the section / material tables (set_s3d_profile, import_s3d_mapping); the same rules as export_cis2 run first (S3D_EXPORT_BLOCKED, force + forceReason). ' +
    'Lines are at most 132 characters; no " or # inside a value. The written text is re-read and compared with the model; a failure refuses with S3D_SELFCHECK_FAILED. ' +
    'The record field order comes from vendor extracts (grade B / C) and is NOT confirmed against the SDNF reference: data.fieldOrder says so. Plates (Packet 20) are not written. ' +
    'Returns data = { filename, text, sha256, version, packets, memberCount, plateCount, maxLineLength, unit, selfCheck, findings, forced, reviewRequired, fieldOrder }.',
  params: z.object({
    ...steelExportParams,
    version: z.literal('3.0').optional().describe('SDNF version: only "3.0" is written.'),
    packets: z
      .array(z.enum(['00', '10', '20']))
      .optional()
      .describe(
        'Packets to write. Packet 00 and 10 are always written; "20" (plates) is accepted but plates are not exported (plateCount 0).',
      ),
    units: z
      .enum(['millimeters', 'meters'])
      .optional()
      .describe('Length unit of the coordinates. Default: the profile length unit (mm = millimeters).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const lengthUnit = params.units === undefined ? undefined : params.units === 'meters' ? 'm' : 'mm';
    const adapter: SteelAdapter = {
      command: 'export_sdnf',
      format: 'sdnf',
      lengthUnit,
      write: (members, s3d, header) => writeSdnf(members, s3d, { ...header, units: header.lengthUnit === 'm' ? 'meters' : 'millimeters' }),
      verify: verifySdnf,
      fileName: (project) => `${fileSlug(project, 'llull')}.sdnf`,
    };
    const outcome = runSteelExport(doc, ctx, adapter, params);
    if (!outcome.ok) return outcome.result;
    const { members, text, header, selfCheck, findings, forced, forcedRules, reviewRequired } = outcome;
    const read = cachedSdnf(text);
    const data = {
      filename: header.fileName,
      text,
      sha256: sha256Hex(text),
      version: '3.0',
      packets: ['00', '10'],
      memberCount: members.length,
      plateCount: 0,
      maxLineLength: read.maxLineLength,
      unit: read.units,
      selfCheck: {
        ok: selfCheck.parseError === null && selfCheck.mismatches.length === 0 && selfCheck.stable,
        members: read.members.length,
        headerCount: read.headerCount,
      },
      findings,
      forced,
      ...(forced ? { forceReason: params.forceReason?.trim() ?? '', forcedRules } : {}),
      reviewRequired,
      fieldOrder:
        'grade B / C: record layout from AVEVA, Tekla, CATIA and kupdf extracts, not confirmed against the SDNF reference (VC-S3D-09 gates only self-consistency)',
    };
    return report(
      doc,
      `export_sdnf: wrote ${members.length} member(s) as SDNF 3.0 ${data.filename} (packets 00, 10; unit ${read.units}; longest line ${read.maxLineLength}); self-check ${data.selfCheck.ok ? 'ok' : 'failed'}${forced ? `; FORCED past ${forcedRules.map((rule) => `${rule.ruleId} x${rule.count}`).join(', ')}` : ''}; field order unconfirmed.`,
      data,
    );
  },
});
