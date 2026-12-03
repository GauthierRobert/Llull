import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { getConstruction, isIsoDate, packageOf } from '../model';
import { workPackageReport as buildReport } from '../report';

const NAME = 'work_package_report';

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant derived afresh from the document: nothing is stored, a moved object, a re-routed run or a renamed tag is followed; rolled-up quantities count each object once; the findings cover the whole document whatever packageId says
 * @failure unknown package -> CWP_UNKNOWN
 */
export const workPackageReport = defineCommand({
  name: NAME,
  description:
    'Query: quantities per work package and the partition check. Each package row (rolled up over its child packages, each object once) gives objectCount and quantities { pipeLengthM (cut pipe, as piping_takeoff totalPipeMm), welds (butt + branch + socket + mitre welds), ' +
    'steelMassKg (members, as quantity_takeoff), concreteM3 (net concrete slabs, walls, columns, beams, footings), cableLengthM (routed cables), ductAreaM2 (duct sheet area) }. data.installable = every installable object counted (building elements of structure / equipment / service kinds, ' +
    'pipe, duct and containment runs, cables) with the document total; data.partition = { iwpSum, documentTotal, equal } where equal is true exactly when every installable object is in exactly one IWP, so the sum over the IWPs is the document takeoff. ' +
    'Each row has schedule { plannedStart, plannedEnd, objectsApproved (design approval: set_object_status approved; a pipe run counts with its line), objectsInstalled, percentComplete (installed objects / objects, from set_installation_progress: the construction progress, not the design approval), late }. data.findings: CWP_LATE (asOf past plannedEnd and under 100 %), CWP_UNASSIGNED (object in no IWP), CWP_DOUBLE_ASSIGNED (in several), CWP_MEMBER_MISSING (a named space / system / object is gone), CWP_QUANTITY_STALE (a run that does not derive, a duct not sized, a cable not routed: left out of the sums). ' +
    'packageId narrows the rows to that package and its descendants; includeObjects lists object ids per row. Does not modify the document. Next: assign_work_package to fix findings.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    packageId: z.string().min(1).optional().describe('Only this package and the packages below it (default every package).'),
    asOf: z
      .string()
      .optional()
      .describe(
        'Calendar date yyyy-mm-dd the schedule is judged at (no clock is read): a package whose plannedEnd is before it and is not 100 % installed is late (CWP_LATE). Omit for no lateness check.',
      ),
    includeObjects: z.boolean().optional().describe('List the object ids of every row (default false: counts and quantities only).'),
  }),
  run: (doc, params): CommandResult => {
    if (params.packageId !== undefined && packageOf(getConstruction(doc), params.packageId) === undefined)
      return refuseConstruction(doc, NAME, 'CWP_UNKNOWN', `no package "${params.packageId}"`, [params.packageId], ['packageId']);
    if (params.asOf !== undefined && !isIsoDate(params.asOf))
      return refuseConstruction(doc, NAME, 'CWP_SCHEDULE_INVALID', `asOf "${params.asOf}" is not a calendar date yyyy-mm-dd`, [], ['asOf']);
    const report = buildReport(doc, params.packageId, params.asOf);
    const counts: Record<string, number> = {};
    for (const finding of report.findings) counts[finding.code] = (counts[finding.code] ?? 0) + 1;
    const rows = report.packages.map(({ objectIds, ...row }) => (params.includeObjects === true ? { ...row, objectIds } : row));
    return {
      document: doc,
      summary: `${NAME}: ${rows.length} package(s), ${report.installable.count} installable object(s), ${report.partition.iwps} IWP(s); ${
        report.partition.equal
          ? 'every object is in exactly one IWP'
          : `${report.findings.length} finding(s): ${Object.entries(counts)
              .map(([code, n]) => `${code} x${n}`)
              .join(', ')}`
      }.`,
      affected: [],
      data: { packages: rows, installable: report.installable, partition: report.partition, findings: report.findings, counts },
    };
  },
});
