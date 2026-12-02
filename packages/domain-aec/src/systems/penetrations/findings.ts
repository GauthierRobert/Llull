/** Findings of the penetration checks (FR-SVC-14..16, systems 03 §4): unopened crossing, firestop rating, orphan and stale provisions. One source for `check_penetrations` and the To Do List. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { round } from '../../shared/numeric';
import { findCrossings, matchProvisions, type Crossing, type CrossingReport } from './crossings';
import { getPenetrations, provisionsOf, type Provision } from './model';
import type { PenetrationFindingCode } from './codes';

export interface PenetrationFinding {
  readonly code: PenetrationFindingCode;
  readonly severity: 'error' | 'warning';
  readonly objectIds: readonly string[];
  readonly message: string;
  readonly fixCommand: string;
}

const at = (point: Vec3): string => `[${point.map((value) => round(value, 1)).join(', ')}]`;

/** Human size of the void a crossing needs without clearance: "ø 114.3" or "300 x 200". */
export const sizeText = (crossing: Crossing): string =>
  crossing.shape === 'round'
    ? `ø ${round(2 * crossing.outerHalf[0], 1)}`
    : `${round(2 * crossing.outerHalf[0], 1)} x ${round(2 * crossing.outerHalf[1], 1)}`;

/** Findings from a crossing report, in crossing order then provision order. */
export function findingsOf(report: CrossingReport, provisions: readonly Provision[]): PenetrationFinding[] {
  const found: PenetrationFinding[] = [];
  for (const crossing of report.crossings)
    if (crossing.status === 'unopened')
      found.push({
        code: 'SVC_UNOPENED_CROSSING',
        severity: 'error',
        objectIds: [crossing.sourceId, crossing.hostId],
        message: `${crossing.sourceKind} ${crossing.sourceId} (${sizeText(crossing)} mm) crosses ${crossing.hostKind} ${crossing.hostMark} (${crossing.hostId}) at ${at(crossing.point)} without an opening or sleeve${crossing.provisionId === undefined ? '' : ` (provision ${crossing.provisionId} is rejected)`}`,
        fixCommand: 'request_provision',
      });
  const matched = matchProvisions(report.crossings, provisions);
  const byProvision = new Map(
    [...matched].map(([key, provision]) => [provision.id, report.crossings.find((crossing) => crossing.key === key) as Crossing]),
  );
  for (const provision of provisions) {
    const crossing = byProvision.get(provision.id);
    if (crossing === undefined) {
      if (provision.status === 'rejected') continue;
      const moved = report.crossings.some(
        (candidate) => candidate.sourceId === provision.sourceId && candidate.hostId === provision.hostId,
      );
      found.push(
        moved
          ? {
              code: 'SVC_PROVISION_STALE',
              severity: 'warning',
              objectIds: [provision.id, provision.sourceId, provision.hostId],
              message: `provision ${provision.id} (${provision.type}, ${provision.status}) was ${provision.realized === undefined ? 'built' : 'cut'} for a position ${provision.sourceId} has left: its frozen void no longer holds the service (remove_provision, then request_provision again)`,
              fixCommand: 'remove_provision',
            }
          : {
              code: 'SVC_PROVISION_ORPHAN',
              severity: 'warning',
              objectIds: [provision.id, provision.sourceId, provision.hostId],
              message: `provision ${provision.id} (${provision.type}) no longer has a crossing: ${provision.sourceId} does not cross ${provision.hostId}`,
              fixCommand: 'remove_provision',
            },
      );
      continue;
    }
    if ((provision.realized?.kind === 'member_opening' || provision.realized?.kind === 'grating_opening') && crossing.status !== 'opened')
      found.push({
        code: 'SVC_PROVISION_STALE',
        severity: 'warning',
        objectIds: [provision.id, provision.sourceId, provision.hostId],
        message: `the ${provision.realized.kind === 'member_opening' ? 'web hole' : 'grating opening'} cut for provision ${provision.id} no longer holds ${provision.sourceId} (the host or the service moved): remove_provision, then request_provision again`,
        fixCommand: 'remove_provision',
      });
    if (provision.requiredRatingMin !== undefined && (provision.firestop?.ratingMin ?? 0) < provision.requiredRatingMin)
      found.push({
        code: 'SVC_FIRESTOP_RATING',
        severity: 'error',
        objectIds: [provision.id, provision.hostId],
        message: `provision ${provision.id} through ${crossing.hostKind} ${crossing.hostMark} needs a firestop rated ${provision.requiredRatingMin} min, ${provision.firestop === undefined ? 'none is assigned' : `${provision.firestop.product} gives ${provision.firestop.ratingMin} min`}`,
        fixCommand: 'assign_firestop',
      });
  }
  return found;
}

/** The findings of the document now. */
export const penetrationFindings = (doc: CadDocument): PenetrationFinding[] =>
  findingsOf(findCrossings(doc), provisionsOf(getPenetrations(doc)));

/** `{ code: count }` of findings (no key for a code without findings). */
export function countByCode(findings: readonly PenetrationFinding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const finding of findings) counts[finding.code] = (counts[finding.code] ?? 0) + 1;
  return counts;
}
