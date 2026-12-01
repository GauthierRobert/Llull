/**
 * Last stage of the package (plant 11 S3D, TECHNICAL_SPEC §5.11): the validation report, the manifest, its own completeness check (S3D-DAT-06) and the
 * `data` of the command result.
 * @invariant the manifest lists every file but itself and the report's hash; the order of `files` is the load order of the routes, then name
 */

import type { S3dModel } from '../model';
import { ALL_S3D_RULES } from '../rules/catalog';
import { countFindings, runRules, statusOf } from '../rules/engine';
import type { ForcedRule } from '../rules/gate';
import type { S3dFinding, S3dRoute, S3dRuleView, WrittenFile } from '../rules/types';
import type { ChangeSet, ObjectHash } from './changeSet';
import { LOAD_ORDER, MANIFEST_NAME, REPORT_NAME, textFile, type PackageFile } from './layout';
import { buildManifest, manifestText } from './manifest';
import { buildReport } from './report';

export interface AssembleInput {
  readonly s3d: S3dModel;
  readonly routes: readonly S3dRoute[];
  readonly files: readonly PackageFile[];
  readonly findings: readonly S3dFinding[];
  readonly forced: boolean;
  readonly forceReason: string | null;
  readonly forcedRules: readonly ForcedRule[];
  readonly timestamp: string;
  readonly objects: readonly ObjectHash[];
  readonly changeSet: ChangeSet | null;
  readonly previousTimestamp: string;
  /** The rule view the package was checked with (the manifest check runs on a copy that holds the manifest). */
  readonly view: S3dRuleView;
}

export interface Assembled {
  readonly files: readonly PackageFile[];
  readonly manifest: Record<string, unknown>;
  readonly report: ReturnType<typeof buildReport>;
  readonly findings: readonly S3dFinding[];
}

const routeRank = (route: PackageFile['route']): number => (route === 'package' ? -1 : LOAD_ORDER.indexOf(route));

/** Files in load order of their route, then by name; the package's own files (manifest, report) come first. */
export const orderedFiles = (files: readonly PackageFile[]): PackageFile[] =>
  [...files].sort((a, b) => routeRank(a.route) - routeRank(b.route) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/** The one S3D-GEN-15 note per rule, whichever pass reported it. */
export function withoutDuplicateOverrides(findings: readonly S3dFinding[]): S3dFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    if (finding.ruleId !== 'S3D-GEN-15') return true;
    const key = finding.ids.join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function assemble(input: AssembleInput): Assembled {
  const status = statusOf(input.findings);
  const report = buildReport(input.routes, status, input.findings);
  const reportFile = textFile(REPORT_NAME, 'package', 'json', `${JSON.stringify(report, null, 2)}\n`);
  const listed = orderedFiles([...input.files, reportFile]);
  const manifest = buildManifest({
    s3d: input.s3d,
    files: listed,
    routes: input.routes,
    status,
    counts: countFindings(input.findings),
    forced: input.forced,
    forceReason: input.forceReason,
    forcedRules: input.forcedRules,
    timestamp: input.timestamp,
    objects: input.objects,
    changeSet: input.changeSet,
    previousTimestamp: input.previousTimestamp,
  });
  const manifestFile = textFile(MANIFEST_NAME, 'package', 'json', manifestText(manifest));
  const written: WrittenFile = {
    name: MANIFEST_NAME,
    route: 'equipment',
    format: 'json',
    content: manifestFile.content ?? '',
    selfCheck: { parseError: null, mismatches: [], stable: true },
  };
  const manifestRule = ALL_S3D_RULES.filter((rule) => rule.id === 'S3D-DAT-06');
  const manifestFindings = runRules(manifestRule, { ...input.view, routes: ['equipment'], written: [written] });
  return {
    files: [manifestFile, ...listed],
    manifest,
    report: { ...report, findings: [...report.findings, ...manifestFindings] },
    findings: [...input.findings, ...manifestFindings],
  };
}
