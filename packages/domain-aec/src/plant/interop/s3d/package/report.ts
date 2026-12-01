/** `validation-report.json` of the package (plant 11 S3D, TECHNICAL_SPEC §7.1): the findings of every route and layer L0-L4, counted. */

import type { S3dCounts, S3dStatus } from '../rules/engine';
import type { S3dFinding, S3dRoute } from '../rules/types';
import { countFindings } from '../rules/engine';

export interface ValidationReport {
  readonly status: S3dStatus;
  readonly counts: S3dCounts;
  readonly byRoute: Readonly<Record<string, S3dCounts>>;
  readonly findings: readonly S3dFinding[];
}

export function buildReport(routes: readonly S3dRoute[], status: S3dStatus, findings: readonly S3dFinding[]): ValidationReport {
  return {
    status,
    counts: countFindings(findings),
    byRoute: Object.fromEntries(
      routes.map((route) => [route, countFindings(findings.filter((finding) => finding.routes.includes(route)))]),
    ),
    findings,
  };
}
