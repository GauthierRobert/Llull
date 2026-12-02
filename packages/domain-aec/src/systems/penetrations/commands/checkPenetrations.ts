/** `check_penetrations` (FR-SVC-14..16): unopened crossings, firestop ratings and orphan provisions. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refusePenetrations } from '../codes';
import { findCrossings } from '../crossings';
import { countByCode, findingsOf } from '../findings';
import { getPenetrations, provisionsOf } from '../model';

/**
 * @affects none; data = { findings, counts: { total, byCode, bySeverity }, clean }
 * @invariant findings: SVC_UNOPENED_CROSSING (error), SVC_FIRESTOP_RATING (error), SVC_PROVISION_ORPHAN (warning), SVC_PROVISION_STALE (warning); the same findings feed todo_list
 * @failure non-mm document -> PEN_UNITS_UNSUPPORTED
 */
export const checkPenetrations = defineCommand({
  name: 'check_penetrations',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Read-only check of the penetrations: SVC_UNOPENED_CROSSING (error: a service crosses a slab / wall / grating / member with no opening, sleeve or provision), SVC_FIRESTOP_RATING (error: a provision with requiredRatingMin has no firestop or one rated lower), ' +
    'SVC_PROVISION_ORPHAN (warning: a provision whose service no longer crosses its host), SVC_PROVISION_STALE (warning: the slab opening cut for a provision no longer holds the moved service). ' +
    'data.findings[] { code, severity, objectIds, message, fixCommand }, data.counts { total, byCode, bySeverity }, data.clean. The same findings appear in todo_list. Mm documents only.',
  params: z.object({}),
  run: (doc, _params, ctx): CommandResult => {
    if (doc.units !== 'mm')
      return refusePenetrations(doc, 'check_penetrations', 'PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const provisions = provisionsOf(getPenetrations(doc));
    const findings = findingsOf(findCrossings(doc, ctx?.spatialIndex), provisions);
    const bySeverity: Record<string, number> = {};
    for (const finding of findings) bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
    return report(
      doc,
      findings.length === 0
        ? `Penetrations clean (${provisions.length} provision(s)).`
        : `${findings.length} penetration finding(s): ${Object.entries(countByCode(findings))
            .map(([code, n]) => `${n} ${code}`)
            .join(', ')}.`,
      { findings, counts: { total: findings.length, byCode: countByCode(findings), bySeverity }, clean: findings.length === 0 },
    );
  },
});
