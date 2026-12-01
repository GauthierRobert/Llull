/**
 * Shared flow of `export_cis2` and `export_sdnf` (plant 11 S3D, TECHNICAL_SPEC §5.2): export-control refusal, profile and scope checks, the
 * pre-write L1-L3 findings of the steel route and the gate (block / force), the write, then L0 + L4 on the written text.
 * @invariant pure; nothing is returned for a file that fails the self-check (S3D_SELFCHECK_FAILED, not forceable)
 */

import type { CadDocument } from '@core/model/types';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { exportRefusal } from '@core/commands/noop';
import { z, confirmExportControlled } from '@core/commands/schema';
import { getBuilding } from '../../../../building/model';
import { ifcScopeOf } from '../../../../building/exchange/ifcScope';
import { membersOf } from '../../../../industrial/common/memberSupport';
import { refuseDat } from '../../../data/codes';
import { refuseS3d } from '../codes';
import { getS3d, type S3dModel } from '../model';
import { ALL_S3D_RULES } from '../rules/catalog';
import { runRules } from '../rules/engine';
import { exportGate, selfCheckGate, type ForcedRule } from '../rules/gate';
import type { S3dFinding, S3dRuleView, WrittenFile, WrittenSelfCheck } from '../rules/types';
import { steelMemberViews, type SteelMemberView } from './memberView';

/** Params every steel export shares (the command schemas spread these). */
export const steelExportParams = {
  memberIds: z
    .array(z.string())
    .optional()
    .describe('Steel member element ids to export, e.g. ["member-1"]. Default: every steel member in scope.'),
  scope: z
    .string()
    .optional()
    .describe(
      'Plant hierarchy node (code, path S1/P1/U10 or id) limiting the export to the members whose plant object sits there or below.',
    ),
  force: z
    .boolean()
    .optional()
    .describe(
      'Write the file although error findings exist (a reviewer decision); needs forceReason. Self-check failures can never be forced.',
    ),
  forceReason: z
    .string()
    .optional()
    .describe('Why the export is forced past its error findings; required with force, recorded in the result.'),
  timestamp: z
    .string()
    .optional()
    .describe('ISO 8601 timestamp written in the file header, e.g. "2026-11-30T00:00:00". Default: project date or 1970-01-01T00:00:00.'),
  confirmExportControlled,
};

export interface SteelExportParams {
  readonly memberIds?: readonly string[] | undefined;
  readonly scope?: string | undefined;
  readonly force?: boolean | undefined;
  readonly forceReason?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly confirmExportControlled?: unknown;
}

export interface SteelHeader {
  readonly fileName: string;
  readonly timestamp: string;
  readonly projectName: string;
  readonly client: string;
  readonly lengthUnit: 'mm' | 'm';
}

export interface SteelAdapter {
  readonly command: 'export_cis2' | 'export_sdnf';
  readonly format: 'cis2' | 'sdnf';
  /** Length unit the file is written in (default: the profile's). */
  readonly lengthUnit?: 'mm' | 'm' | undefined;
  readonly write: (members: readonly SteelMemberView[], s3d: S3dModel, header: SteelHeader) => string;
  readonly verify: (text: string, members: readonly SteelMemberView[], s3d: S3dModel, rewrite: () => string) => WrittenSelfCheck;
  readonly fileName: (projectName: string) => string;
}

export interface SteelExported {
  readonly ok: true;
  readonly members: readonly SteelMemberView[];
  readonly text: string;
  readonly header: SteelHeader;
  readonly selfCheck: WrittenSelfCheck;
  readonly findings: readonly S3dFinding[];
  readonly forced: boolean;
  readonly forcedRules: readonly ForcedRule[];
  readonly reviewRequired: boolean;
}

type ScopeOutcome = { readonly ok: true; readonly ids: ReadonlySet<string> } | { readonly ok: false; readonly result: CommandResult };

function scopeOf(doc: CadDocument, command: string, params: SteelExportParams): ScopeOutcome {
  const all = membersOf(getBuilding(doc)).map((member) => member.id);
  let ids = new Set(all);
  if (params.memberIds !== undefined) {
    const unknown = params.memberIds.filter((id) => !ids.has(id));
    if (unknown.length > 0)
      return {
        ok: false,
        result: refuseS3d(doc, command, 'S3D_PARAM_INVALID', `no steel member ${unknown.join(', ')}`, unknown, ['memberIds']),
      };
    ids = new Set(params.memberIds);
  }
  if (params.scope !== undefined) {
    const scoped = ifcScopeOf(doc, params.scope);
    if (!scoped.ok) return { ok: false, result: refuseDat(doc, command, 'DAT_HIERARCHY_UNKNOWN', scoped.message, [], ['scope']) };
    ids = new Set([...ids].filter((id) => scoped.scope.elementMembership(id) === 'inScope'));
  }
  return { ok: true, ids };
}

const blocked = (
  doc: CadDocument,
  command: string,
  code: string,
  message: string,
  ruleIds: readonly string[],
  findings: readonly S3dFinding[],
): CommandResult => {
  const refusal = refuseS3d(doc, command, code, message, [], [], { ruleIds, findings });
  return { ...refusal, data: { ruleIds, findings } };
};

export function runSteelExport(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  adapter: SteelAdapter,
  params: SteelExportParams,
): SteelExported | { readonly ok: false; readonly result: CommandResult } {
  const { command } = adapter;
  const refused = exportRefusal(doc, command, 'data', params.confirmExportControlled, ctx);
  if (refused !== null) return { ok: false, result: refused };
  const s3d = getS3d(doc);
  if (s3d === null)
    return { ok: false, result: refuseS3d(doc, command, 'S3D_PROFILE_MISSING', 'no Smart 3D profile is set', [], ['plant.s3d']) };
  const scoped = scopeOf(doc, command, params);
  if (!scoped.ok) return scoped;
  const profile = { ...s3d.profile, units: { ...s3d.profile.units, length: adapter.lengthUnit ?? s3d.profile.units.length } };
  const members = steelMemberViews(doc, profile, scoped.ids);
  if (members.length === 0)
    return { ok: false, result: refuseS3d(doc, command, 'S3D_STL_NONE', 'no steel member in scope', [], ['memberIds']) };
  const confirmed = params.confirmExportControlled !== undefined && params.confirmExportControlled !== false;
  const view: S3dRuleView = { doc, s3d, routes: ['steel'], scope: scoped.ids, exportControlConfirmed: confirmed };
  const pre = runRules(ALL_S3D_RULES, view, { layers: ['L1', 'L2', 'L3'] });
  const gate = exportGate(pre, params.force, params.forceReason);
  if (!gate.ok) return { ok: false, result: blocked(doc, command, gate.code, gate.message, gate.ruleIds, gate.findings) };
  const building = getBuilding(doc);
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(building.project.date);
  const header: SteelHeader = {
    fileName: adapter.fileName(building.project.name),
    timestamp: params.timestamp ?? (isoDate ? `${building.project.date}T00:00:00` : '1970-01-01T00:00:00'),
    projectName: building.project.name,
    client: building.project.client,
    lengthUnit: profile.units.length,
  };
  const write = (): string => adapter.write(members, s3d, header);
  const text = write();
  const selfCheck = adapter.verify(text, members, s3d, write);
  const file: WrittenFile = {
    name: header.fileName,
    route: 'steel',
    format: adapter.format,
    content: text,
    selfCheck,
    meta: { memberCount: members.length, unitDeclared: true },
  };
  const post = runRules(ALL_S3D_RULES, { ...view, written: [file], forcedRules: gate.forcedRules }, { layers: ['L0', 'L4', 'meta'] });
  const failed = selfCheckGate(post);
  if (failed !== null) return { ok: false, result: blocked(doc, command, failed.code, failed.message, failed.ruleIds, failed.findings) };
  const findings = [...pre, ...post];
  return {
    ok: true,
    members,
    text,
    header,
    selfCheck,
    findings,
    forced: gate.forced,
    forcedRules: gate.forcedRules,
    reviewRequired: gate.forced || findings.some((finding) => finding.grade === 'C' && finding.severity === 'warning'),
  };
}
