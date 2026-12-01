/**
 * `export_ifc` with the Smart 3D profile (plant 11 S3D, TECHNICAL_SPEC §5.2, §5.3, §5.12): builds the IFC4 file with the S3D option set, re-parses it with
 * the independent STEP reader (L4), runs the reference rules over the written text, applies the export gate and returns `data.s3d`.
 * @invariant the file is the plain IFC4 export plus the S3D options; two builds of the same document and profile are byte-identical
 * @failure no profile -> S3D_PROFILE_MISSING; IFC4X3_ADD2 or a profile schema other than IFC4 -> S3D_PROFILE_SCHEMA; error findings -> S3D_EXPORT_BLOCKED unless forced with a reason;
 *   an L0 / L4 error or a re-parse that disagrees with the writer -> S3D_SELFCHECK_FAILED (never forceable)
 */

import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { readStep, type StepFile } from '@lib/stepRead';
import { refuseS3d } from '../../plant/interop/s3d/codes';
import { exportGate, selfCheckGate } from '../../plant/interop/s3d/rules/gate';
import type { S3dFinding, S3dRuleView, WrittenFile, WrittenSelfCheck } from '../../plant/interop/s3d/rules/types';
import { forcedFindings, runS3dChecks, s3dCheckerInstalled, s3dProfileView } from '../../plant/interop/s3d/view';
import { scopeOfNode } from '../../plant/interop/s3d/views/objects';
import { summariseIfc } from '../../plant/data/ifcRead/summary';
import { getBuilding } from '../model';
import { buildIfc, type IfcExport } from './ifcBuild';
import type { IfcScope } from './ifcScope';
import type { PlantIfcOptions } from './ifcPlant';
import { type Box3, IFC4_ENTITIES, ifcS3dRun, plantBox } from './ifcS3d';
import { modelBoundsM } from './ifcS3dBounds';

export interface IfcS3dData {
  readonly lengthUnit: 'mm';
  readonly sitePlacementMm: readonly [number, number, number];
  readonly rotationDeg: number;
  readonly bboxModelM: Box3 | null;
  readonly bboxPlantM: Box3 | null;
  readonly ifc4x3EntityCount: number;
  readonly proxies: IfcExport['proxies'];
  readonly findings: readonly S3dFinding[];
  readonly selfCheck: WrittenSelfCheck & { readonly ok: boolean };
  readonly forced: boolean;
  readonly forceReason: string | null;
  readonly forcedRules: readonly { readonly ruleId: string; readonly count: number }[];
  readonly reviewRequired: boolean;
}

export interface IfcS3dInput {
  readonly stamp: string;
  readonly options: Omit<PlantIfcOptions, 's3d'>;
  readonly scope: IfcScope | null;
  readonly requestedSchema: 'IFC4' | 'IFC4X3_ADD2';
  readonly force: boolean | undefined;
  readonly forceReason: string | undefined;
  /** The `plant.scope` node reference the rules are scoped to; undefined = the whole document. */
  readonly scopeNode: string | undefined;
  /** The caller's `confirmExportControlled` (S3D-GEN-09). */
  readonly confirm: unknown;
}

export type IfcS3dOutcome =
  | { readonly ok: true; readonly result: IfcExport; readonly s3d: IfcS3dData }
  | { readonly ok: false; readonly refusal: CommandResult };

const COMMAND = 'export_ifc';

/** L4: the written text re-read by `@lib/stepRead` and the `ifc_summary` counting code against what the writer counted. */
export function ifcSelfCheck(result: IfcExport, rebuilt: string, file: StepFile): WrittenSelfCheck {
  const summary = summariseIfc(result.ifc);
  const parseError = file.errors[0] ?? (summary.ok ? null : summary.message);
  if (!summary.ok) return { parseError, mismatches: [], stable: rebuilt === result.ifc };
  const mismatches: string[] = [];
  const found = summary.summary;
  if (found.schema !== result.schema) mismatches.push(`schema: written ${result.schema}, read ${found.schema}`);
  if (found.entityCount !== result.entityCount) mismatches.push(`entities: written ${result.entityCount}, read ${found.entityCount}`);
  for (const [name, count] of Object.entries(result.counts)) {
    const read = found.counts[name] ?? found.counts[name.toUpperCase()] ?? 0;
    if (read !== count) mismatches.push(`${name}: written ${count}, read ${read}`);
  }
  return { parseError, mismatches, stable: rebuilt === result.ifc };
}

function refusal(
  doc: CadDocument,
  code: string,
  message: string,
  paths: readonly string[],
  detail?: Record<string, unknown>,
): IfcS3dOutcome {
  return { ok: false, refusal: refuseS3d(doc, COMMAND, code, message, [], paths, detail) };
}

export function exportIfcS3d(doc: CadDocument, input: IfcS3dInput): IfcS3dOutcome {
  const s3d = s3dProfileView(doc);
  if (s3d === null) return refusal(doc, 'S3D_PROFILE_MISSING', 'the document has no Smart 3D profile', ['profile']);
  if (!s3dCheckerInstalled())
    return refusal(doc, 'S3D_PARAM_INVALID', 's3d-interop plugin not installed: the S3D rules cannot run', ['profile']);
  if (input.requestedSchema !== 'IFC4' || s3d.profile.ifc.schema !== 'IFC4')
    return refusal(
      doc,
      'S3D_PROFILE_SCHEMA',
      `the S3D reference IFC is written as IFC4 (schema ${input.requestedSchema}, profile ${s3d.profile.ifc.schema}); IFC4X3 is not documented as readable by Smart Interop Publisher and IFC2X3 is not written yet`,
      ['schema'],
    );
  if (s3d.profile.units.length !== 'mm')
    return refusal(doc, 'S3D_PARAM_INVALID', 'the reference IFC is written in millimetres: profile.units.length must be "mm"', [
      'profile.units.length',
    ]);
  const run = ifcS3dRun(s3d, getBuilding(doc).project.name);
  const options: PlantIfcOptions = { ...input.options, s3d: run };
  const result = buildIfc(doc, input.stamp, 'IFC4', options, input.scope);
  const file = readStep(result.ifc);
  const selfCheck = ifcSelfCheck(result, buildIfc(doc, input.stamp, 'IFC4', options, input.scope).ifc, file);
  const written: WrittenFile = {
    name: result.filename,
    route: 'reference',
    format: 'ifc',
    content: result.ifc,
    selfCheck,
    meta: { stepFile: file },
  };
  const scopeIds = input.scopeNode === undefined ? undefined : (scopeOfNode(doc, input.scopeNode) ?? undefined);
  const view: S3dRuleView = {
    doc,
    s3d,
    routes: ['reference'],
    scope: scopeIds,
    written: [written],
    exportControlConfirmed: input.confirm !== undefined && input.confirm !== false,
  };
  const checked = runS3dChecks(view);
  const failed = selfCheckGate(checked);
  if (failed !== null || selfCheck.parseError !== null || selfCheck.mismatches.length > 0)
    return refusal(
      doc,
      'S3D_SELFCHECK_FAILED',
      failed?.message ?? `the written IFC failed the self-check: ${selfCheck.parseError ?? selfCheck.mismatches.join('; ')}`,
      ['ifc'],
      { ruleIds: failed?.ruleIds ?? [], findings: failed?.findings ?? [], selfCheck },
    );
  const gate = exportGate(checked, input.force, input.forceReason);
  if (!gate.ok) return refusal(doc, gate.code, gate.message, ['force'], { ruleIds: gate.ruleIds, findings: gate.findings });
  const findings = [...checked, ...forcedFindings(view, gate.forcedRules)];
  const bboxModelM = modelBoundsM(file);
  const data: IfcS3dData = {
    lengthUnit: 'mm',
    sitePlacementMm: run.offsetMm,
    rotationDeg: run.rotationDeg,
    bboxModelM,
    bboxPlantM: bboxModelM === null ? null : plantBox(bboxModelM, run),
    ifc4x3EntityCount: [...file.entities.values()].filter((entity) => !IFC4_ENTITIES.has(entity.type)).length,
    proxies: result.proxies,
    findings,
    selfCheck: { ...selfCheck, ok: true },
    forced: gate.forced,
    forceReason: gate.forced ? (input.forceReason ?? null) : null,
    forcedRules: gate.forcedRules,
    reviewRequired: gate.forced || findings.some((finding) => finding.grade === 'C' && finding.severity === 'warning'),
  };
  return { ok: true, result, s3d: data };
}
