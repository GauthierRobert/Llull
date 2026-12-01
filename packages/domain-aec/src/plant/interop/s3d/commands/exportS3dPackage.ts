import { defineCommand, z, confirmExportControlled } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportPackage } from '../package/orchestrate';
import { S3D_ROUTES } from '../rules/types';

const NAME = 'export_s3d_package';

/**
 * @affects none (read-only query: files, manifest and report are returned in `data`; `llull export_s3d_package --save <dir>` writes them)
 * @invariant the same rules as check_s3d_export run first (L1-L3), then the gate (errors block unless force + forceReason), then every route exporter through the registry with the profile, the sheets and the per-tag STEP files, then L0 / L4 on every file written (never forceable); byte-identical for the same document, profile, tables and timestamp; kernel-optional: without a kernel only the geometry files are skipped (S3D_EQP_NO_KERNEL warning)
 * @failure no profile -> S3D_PROFILE_MISSING; unknown scope -> DAT_HIERARCHY_UNKNOWN; no object for the routes -> S3D_ROUTE_EMPTY; error findings -> S3D_EXPORT_BLOCKED (data.ruleIds, data.findings); force without reason -> S3D_FORCE_REASON_MISSING; L0 / L4 error on a written file -> S3D_SELFCHECK_FAILED (nothing returned); unreadable previousManifest -> S3D_PARAM_INVALID; an exporter's own refusal is returned as it is; export-controlled content -> MAT_EXPORT_CONTROLLED
 */
export const exportS3dPackage = defineCommand({
  name: NAME,
  annotations: { readOnly: true, idempotent: true, kernelOptional: true },
  description:
    'Write the Smart 3D (Octave Forte 3D) hand-over package of the model, read-only: runs the S3D rule catalogue (check_s3d_export, layers L1-L3), refuses with S3D_EXPORT_BLOCKED while error findings remain, then calls the route exporters with the profile ' +
    '(reference: IFC4 via export_ifc profile s3d; steel: CIS/2 and / or SDNF per profile.steel.routes; piping: PCF per line plus the .s3dmap.csv sidecars via export_pcf profile s3d; equipment: the equipment, nozzle and hierarchy sheets ' +
    '(CSV or XLSX per profile.equipment.sheetFormat) and one STEP AP242 file per equipment tag at the equipment local datum; pid: DEXPI) and re-reads every file written (L0 syntax, L4 self-check; a failure refuses with S3D_SELFCHECK_FAILED and returns nothing, even with force). ' +
    'Needs set_s3d_profile and the mapping tables the routes use (import_s3d_mapping: equipment_class, codelist, size and hierarchy for equipment; section, material, member_type for steel; spec, component, size for piping). ' +
    'Kernel-optional: without the exact kernel the per-tag STEP files are skipped with the warning S3D_EQP_NO_KERNEL and every other file is written. ' +
    'Nozzle sheet: position in plant coordinates (metres, profile origin offset and rotation applied), outward direction and secondary vector, NPD in the profile NPD system, codelist values through the codelist table, FlowDirection from the connected lines (in / out / both), ' +
    'EndPractice / ScheduleThickness / EndStandard from the codelist default rows (listed in the Defaulted column, warning S3D_EQP_FIELD_DEFAULTED). `scope` = a hierarchy node (code, S1/P1/U10 path or id) limits every route to the objects under it. ' +
    'force + forceReason writes the package although error findings exist (a reviewer decision): the manifest records forced, forceReason and the forced rules, and reviewRequired is set. previousManifest (the text of an earlier manifest.json) adds the change set: changes.csv (new / changed / unchanged / deleted per object), deleted objects as S3D_DAT_DELETED and the create-only note of Smart 3D Import Structure. ' +
    'Returns data = { files [{ name (relative path, e.g. equipment/nozzles.csv), route, content (text) or base64 (xlsx), sha256, bytes, rows?, schema?, selfCheck? }] (write them with --save <dir>), manifest, report { status pass | warn | fail, counts, byRoute, findings }, forced, forceReason, forcedRules, reviewRequired, summaryByRoute, routes, geometry { written, skipped } }. ' +
    'Refusals: S3D_PROFILE_MISSING, DAT_HIERARCHY_UNKNOWN, S3D_ROUTE_EMPTY, S3D_EXPORT_BLOCKED, S3D_FORCE_REASON_MISSING, S3D_SELFCHECK_FAILED, S3D_PARAM_INVALID, MAT_EXPORT_CONTROLLED and the refusal of a route exporter (ISO_*, S3D_*, PID_*).',
  params: z.object({
    routes: z
      .array(z.enum(S3D_ROUTES))
      .max(5)
      .optional()
      .describe('Routes to write: reference, steel, piping, equipment, pid. Default: every route that has objects.'),
    scope: z
      .string()
      .optional()
      .describe('Hierarchy node (code, S1/P1/U10 path or id): only the objects assigned under it are exported. Default: the whole model.'),
    force: z
      .boolean()
      .optional()
      .describe(
        'Write the package although error findings exist (a reviewer decision); needs forceReason. Self-check failures (L0 / L4) can never be forced. Default false.',
      ),
    forceReason: z
      .string()
      .min(1)
      .optional()
      .describe('Why the export is forced past its error findings; required with force, recorded in the manifest.'),
    timestamp: z
      .string()
      .optional()
      .describe(
        'ISO 8601 timestamp written in the file headers and the manifest, e.g. "2026-11-30T00:00:00". Default 1970-01-01T00:00:00 (reproducible bytes).',
      ),
    previousManifest: z
      .string()
      .max(16 * 1024 * 1024)
      .optional()
      .describe(
        'Text of the manifest.json of the previous package (at most 16 MB, 200000 objects, keys up to 1024 characters): the new package lists new / changed / unchanged / deleted objects in changes.csv and the manifest.',
      ),
    registers: z
      .enum(['generic', 'cfihos-subset'])
      .optional()
      .describe(
        'Also write the plant handover registers (export_handover) under registers/ with this profile, together with the equipment route; cfihos-subset is UNVERIFIED. Default: no registers.',
      ),
    dexpiVersion: z.enum(['1.3', '2.0']).optional().describe('DEXPI version of the pid route: 1.3 (Proteus XML, default) or 2.0.'),
    confirmExportControlled,
  }),
  run: (doc, params, ctx): CommandResult => exportPackage(doc, params, ctx),
});
