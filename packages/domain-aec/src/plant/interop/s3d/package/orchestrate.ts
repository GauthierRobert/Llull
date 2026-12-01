/**
 * Orchestration of `export_s3d_package` (plant 11 S3D, TECHNICAL_SPEC §5.11): check -> gate -> route exporters -> sheets -> L0 / L4 per file -> manifest -> report.
 * @invariant never mutates the document; the files, manifest and report are returned in `data`
 */

import { exportRefusal, report } from '@core/commands/noop';
import { getCommand } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { appendAll } from '@lib/appendAll';
import { getBuilding } from '../../../../building/model';
import { refuseS3d } from '../codes';
import { equipmentViews } from '../equipment/equipmentView';
import { getS3d, type S3dModel } from '../model';
import { ALL_S3D_RULES } from '../rules/catalog';
import { compareFindings, countFindings, runRules } from '../rules/engine';
import { exportGate, selfCheckGate, type GateOutcome } from '../rules/gate';
import { S3D_ROUTES, type S3dFinding, type S3dLayer, type S3dRoute, type S3dRuleView, type WrittenFile } from '../rules/types';
import { routeCounts, routesPresent, ruleViewOf, scopeOfNode } from '../views/objects';
import { assemble, orderedFiles, withoutDuplicateOverrides } from './assemble';
import { changesCsv, diffObjects, parsePreviousManifest, type ChangeSet, type ObjectHash } from './changeSet';
import { equipmentRoute } from './equipmentRoute';
import { CHANGES_NAME, scopeStem, textFile, writtenOf, type PackageFile } from './layout';
import { pidRoute, pipingRoute, referenceRoute, registersRoute, steelRoute, type RouteInput, type RouteOutcome } from './routes';

const NAME = 'export_s3d_package';
const DEFAULT_TIMESTAMP = '1970-01-01T00:00:00';
const PRE_LAYERS: readonly S3dLayer[] = ['L1', 'L2', 'L3'];
const POST_LAYERS: readonly S3dLayer[] = ['L0', 'L4', 'meta'];
/** Rules that need the written files before they can say anything (L1 by layer): run after the write. */
const LATE_RULES = new Set(['S3D-EQP-11', 'S3D-DAT-08']);
const CLEAN = { parseError: null, mismatches: [], stable: true } as const;

export interface PackageParams {
  readonly routes?: readonly S3dRoute[] | undefined;
  readonly scope?: string | undefined;
  readonly force?: boolean | undefined;
  readonly forceReason?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly previousManifest?: string | undefined;
  readonly registers?: 'generic' | 'cfihos-subset' | undefined;
  readonly dexpiVersion?: '1.3' | '2.0' | undefined;
  readonly confirmExportControlled?: unknown;
}

const blocked = (
  doc: CadDocument,
  code: string,
  message: string,
  ruleIds: readonly string[],
  findings: readonly S3dFinding[],
): CommandResult => ({ ...refuseS3d(doc, NAME, code, message, [], [], { ruleIds, findings }), data: { ruleIds, findings } });

interface Request {
  readonly s3d: S3dModel;
  readonly routes: readonly S3dRoute[];
  readonly scopeIds: ReadonlySet<string> | undefined;
  readonly previous: Extract<ReturnType<typeof parsePreviousManifest>, { ok: true }> | null;
}

/** The profile, scope, routes and previous manifest of a call, or the refusal. */
function resolveRequest(doc: CadDocument, params: PackageParams): Request | CommandResult {
  const s3d = getS3d(doc);
  if (s3d === null) return refuseS3d(doc, NAME, 'S3D_PROFILE_MISSING', 'no Smart 3D profile is set', [], ['plant.s3d']);
  const scopeIds = params.scope === undefined ? undefined : scopeOfNode(doc, params.scope);
  if (scopeIds === null)
    return refuseS3d(doc, NAME, 'DAT_HIERARCHY_UNKNOWN', `no (or an ambiguous) hierarchy node "${params.scope}"`, [], ['scope']);
  const counts = routeCounts(doc, scopeIds);
  const routes = params.routes === undefined ? routesPresent(counts) : S3D_ROUTES.filter((route) => params.routes?.includes(route));
  if (!routes.some((route) => counts[route] > 0))
    return refuseS3d(
      doc,
      NAME,
      'S3D_ROUTE_EMPTY',
      `no object for ${params.routes === undefined ? 'any route' : `the route(s) ${routes.join(', ')}`}`,
      [],
      ['routes'],
    );
  const previous = params.previousManifest === undefined ? null : parsePreviousManifest(params.previousManifest);
  if (previous?.ok === false) return refuseS3d(doc, NAME, 'S3D_PARAM_INVALID', previous.message, [], ['previousManifest']);
  return { s3d, routes, scopeIds, previous };
}

interface Ran {
  readonly files: readonly PackageFile[];
  readonly objects: readonly ObjectHash[];
  readonly equipment: ReturnType<typeof equipmentRoute> | undefined;
}

/** The files of the routes in load order; the first refusal of an exporter stops the package. */
function runRoutes(routes: readonly S3dRoute[], input: RouteInput, params: PackageParams): Ran | CommandResult {
  const files: PackageFile[] = [];
  const objects: ObjectHash[] = [];
  let equipment: ReturnType<typeof equipmentRoute> | undefined;
  const equipmentStep = (): RouteOutcome => {
    equipment = equipmentRoute(input, equipmentViews(input.doc, input.s3d, input.scopeIds));
    const extra = params.registers === undefined ? null : registersRoute(input, params.registers);
    if (extra?.ok === false) return extra;
    return { ok: true, files: [...equipment.files, ...(extra?.files ?? [])], objects: equipment.objects };
  };
  const steps: ReadonlyArray<readonly [S3dRoute, () => RouteOutcome]> = [
    ['reference', () => referenceRoute(input)],
    ['steel', () => steelRoute(input)],
    ['equipment', equipmentStep],
    ['piping', () => pipingRoute(input)],
    ['pid', () => pidRoute(input)],
  ];
  for (const [route, step] of steps) {
    if (!routes.includes(route)) continue;
    const outcome = step();
    if (!outcome.ok) return outcome.result;
    appendAll(files, outcome.files);
    appendAll(objects, outcome.objects);
  }
  return { files, objects, equipment };
}

const byKey = (a: ObjectHash, b: ObjectHash): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

interface Checked {
  readonly files: readonly PackageFile[];
  readonly findings: readonly S3dFinding[];
  readonly changeSet: ChangeSet | null;
  readonly gate: Extract<GateOutcome, { ok: true }>;
}

/**
 * The rules that need the files (S3D-EQP-11, S3D-DAT-08) gated like the pre-write ones, then L0 / L4 (never forceable) over everything written.
 * @invariant an error finding of a late rule (a profile raised its severity) blocks the package like any other error unless forced; the forced rules cover both passes
 */
function checkWritten(
  doc: CadDocument,
  params: PackageParams,
  request: Request,
  view: S3dRuleView,
  pre: readonly S3dFinding[],
  ran: Ran,
): Checked | CommandResult {
  const { routes, previous } = request;
  const changeSet = previous === null ? null : diffObjects(previous.objects, ran.objects);
  const changes =
    changeSet === null ? [] : [textFile(CHANGES_NAME, 'package', 'csv', changesCsv(changeSet), { meta: { deleted: changeSet.deleted } })];
  const files = [...ran.files, ...changes];
  const written: WrittenFile[] = files.map((file) => writtenOf(file, CLEAN));
  if (ran.equipment !== undefined) written.push(ran.equipment.intent);
  const late = runRules(
    ALL_S3D_RULES.filter((rule) => LATE_RULES.has(rule.id)),
    { ...view, routes: [...new Set<S3dRoute>([...routes, 'equipment'])], written },
  );
  const gate = exportGate([...pre, ...late], params.force, params.forceReason);
  if (!gate.ok) return blocked(doc, gate.code, gate.message, gate.ruleIds, gate.findings);
  const post = runRules(ALL_S3D_RULES, { ...view, written, forcedRules: gate.forcedRules }, { layers: POST_LAYERS });
  const failed = selfCheckGate(post);
  if (failed !== null) return blocked(doc, failed.code, failed.message, failed.ruleIds, failed.findings);
  return { files, findings: withoutDuplicateOverrides([...pre, ...late, ...post]).sort(compareFindings), changeSet, gate };
}

/** `export_s3d_package` (see the command description). */
export function exportPackage(doc: CadDocument, params: PackageParams, ctx: ExecutionContext | undefined): CommandResult {
  const refused = exportRefusal(doc, NAME, 'data', params.confirmExportControlled, ctx);
  if (refused !== null) return refused;
  const request = resolveRequest(doc, params);
  if ('summary' in request) return request;
  const { s3d, routes, scopeIds, previous } = request;
  const confirmed = params.confirmExportControlled !== undefined && params.confirmExportControlled !== false;
  const view: S3dRuleView = { ...ruleViewOf(doc, routes, scopeIds), exportControlConfirmed: confirmed };
  const pre = runRules(ALL_S3D_RULES, view, { layers: PRE_LAYERS });
  const gate = exportGate(pre, params.force, params.forceReason);
  if (!gate.ok) return blocked(doc, gate.code, gate.message, gate.ruleIds, gate.findings);
  const timestamp = params.timestamp ?? DEFAULT_TIMESTAMP;
  const input: RouteInput = {
    doc,
    ctx,
    lookup: ctx?.registry ?? getCommand,
    s3d,
    stem: scopeStem(params.scope, getBuilding(doc).project.name),
    scope: params.scope,
    scopeIds,
    timestamp,
    force: params.force,
    forceReason: params.forceReason,
    confirm: params.confirmExportControlled,
    dexpiVersion: params.dexpiVersion ?? '1.3',
  };
  const ran = runRoutes(routes, input, params);
  if ('summary' in ran) return ran;
  const checked = checkWritten(doc, params, request, view, pre, ran);
  if ('summary' in checked) return checked;
  const { gate: finalGate } = checked;
  const forceReason = finalGate.forced ? (params.forceReason?.trim() ?? '') : null;
  const assembled = assemble({
    s3d,
    routes,
    files: checked.files,
    findings: checked.findings,
    forced: finalGate.forced,
    forceReason,
    forcedRules: finalGate.forcedRules,
    timestamp,
    objects: [...ran.objects].sort(byKey),
    changeSet: checked.changeSet,
    previousTimestamp: previous === null ? '' : previous.timestamp,
    view,
  });
  const manifestFailed = selfCheckGate(assembled.findings.filter((finding) => finding.ruleId === 'S3D-DAT-06'));
  if (manifestFailed !== null)
    return blocked(doc, manifestFailed.code, manifestFailed.message, manifestFailed.ruleIds, manifestFailed.findings);
  const total = countFindings(assembled.findings);
  const reviewRequired = finalGate.forced || assembled.findings.some((finding) => finding.grade === 'C' && finding.severity === 'warning');
  const ordered = orderedFiles(assembled.files);
  const summaryByRoute = Object.fromEntries(
    routes.map((route) => {
      const own = ordered.filter((file) => file.route === route);
      return [
        route,
        {
          files: own.length,
          bytes: own.reduce((sum, file) => sum + file.bytes, 0),
          ...countFindings(assembled.findings.filter((finding) => finding.routes.includes(route))),
        },
      ];
    }),
  );
  const forcedText = finalGate.forced
    ? `; FORCED past ${finalGate.forcedRules.map((rule) => `${rule.ruleId} x${rule.count}`).join(', ')}`
    : '';
  const changeText =
    checked.changeSet === null
      ? ''
      : `; ${checked.changeSet.counts.new} new, ${checked.changeSet.counts.changed} changed, ${checked.changeSet.counts.deleted} deleted since the previous package`;
  return report(
    doc,
    `${NAME}: ${ordered.length} file(s) over ${routes.join(', ')}; status ${assembled.report.status} - ${total.error} error, ${total.warning} warning, ${total.info} info${forcedText}${reviewRequired ? '; review required' : ''}${changeText}.`,
    {
      files: ordered,
      manifest: assembled.manifest,
      report: assembled.report,
      forced: finalGate.forced,
      forceReason,
      forcedRules: finalGate.forcedRules,
      reviewRequired,
      summaryByRoute,
      routes,
      geometry: { written: ran.equipment?.geometry?.files.map((file) => file.name) ?? [], skipped: ran.equipment?.geometry?.skipped ?? [] },
    },
  );
}
