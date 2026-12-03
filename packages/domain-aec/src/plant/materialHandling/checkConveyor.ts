/** `check_conveyor` (gap 12 S3P-CIV-03): the findings (stable codes) of one or every conveyor and of the transfer chutes, with capacity and path data. Read only. */

import { appendAll } from '@lib/appendAll';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { analyse, analyseChute, type Finding } from './analysis';
import { refuse } from './codes';
import { conveyorData, findConveyor } from './lookup';
import { chutesOf, conveyorsOf, getMaterialHandling } from './model';

/**
 * @affects none
 * @invariant pure query; findings in conveyor then chute order: CNV_INCLINE, CNV_CONVEX_RADIUS, CNV_CONCAVE_RADIUS (needs tensionN), CNV_CAPACITY (needs requiredTph); chutes: CHT_DROP_HEIGHT, CHT_IMPACT_ANGLE, CHT_TARGET_OFFSET, CHT_CONVEYOR_UNKNOWN / CHT_RECEIVER_UNKNOWN / CHT_TARGET_ABOVE for a chute without geometry
 * @failure non-mm document -> CNV_UNITS_UNSUPPORTED; unknown conveyor -> CNV_UNKNOWN
 */
export const checkConveyor = defineCommand({
  name: 'check_conveyor',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Check belt conveyors and their transfer chutes: slope above the maximum inclination of the material (CNV_INCLINE), convex curve radius below the minimum for the belt (CNV_CONVEX_RADIUS), concave radius below the belt lift-off radius T / (m_belt g cos slope) when the conveyor has tensionN (CNV_CONCAVE_RADIUS), slope reaching the surcharge angle (CNV_SLOPE_SURCHARGE), capacity below requiredTph (CNV_CAPACITY); ' +
    'chutes: drop above the maximum (CHT_DROP_HEIGHT), impact angle on the receiver above the maximum (CHT_IMPACT_ANGLE), free landing further than the chute width from the target (CHT_TARGET_OFFSET), or no geometry (CHT_CONVEYOR_UNKNOWN, CHT_RECEIVER_UNKNOWN, CHT_TARGET_ABOVE). ' +
    'conveyor (id or mark) limits the check to one conveyor and the chutes that touch it (default all). Returns conveyors [{ id, mark, lengthMm, riseMm, maxSlopeDeg, crossSection, capacity, ports, findings }], chutes [{ id, mark, dropMm, impactDeg, offsetMm, findings }], findings[] (every finding), counts { error, warning }.',
  params: z.object({ conveyor: z.string().min(1).optional().describe('Conveyor id or mark (default every conveyor).') }),
  run: (doc, { conveyor }): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'check_conveyor', 'CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    const slice = getMaterialHandling(doc);
    const only = conveyor === undefined ? undefined : findConveyor(slice, conveyor);
    if (conveyor !== undefined && only === undefined)
      return refuse(doc, 'check_conveyor', 'CNV_UNKNOWN', `no conveyor ${conveyor}`, [], ['conveyor']);
    const findings: Finding[] = [];
    const conveyors = conveyorsOf(slice)
      .filter((record) => only === undefined || record.id === only.id)
      .flatMap((record) => {
        const analysis = analyse(record);
        if ('problem' in analysis) {
          findings.push({
            code: 'CNV_PATH_INVALID',
            severity: 'error',
            message: `${record.mark}: ${analysis.problem}`,
            objectIds: [record.id],
          });
          return [];
        }
        appendAll(findings, analysis.findings);
        return [conveyorData(analysis)];
      });
    const chutes = chutesOf(slice)
      .filter((chute) => only === undefined || chute.fromConveyor === only.id || ('conveyor' in chute.to && chute.to.conveyor === only.id))
      .map((chute) => {
        const analysis = analyseChute(slice, chute);
        if ('problem' in analysis) {
          const finding: Finding = {
            code: analysis.code,
            severity: 'error',
            message: `${chute.mark}: ${analysis.problem}`,
            objectIds: [chute.id],
          };
          findings.push(finding);
          return { id: chute.id, mark: chute.mark, findings: [finding] };
        }
        appendAll(findings, analysis.findings);
        return {
          id: chute.id,
          mark: chute.mark,
          dropMm: Math.round(analysis.dropMm * 10) / 10,
          impactDeg: Math.round(analysis.impactDeg * 100) / 100,
          offsetMm: Math.round(analysis.offsetMm * 10) / 10,
          findings: analysis.findings,
        };
      });
    const counts = {
      error: findings.filter((finding) => finding.severity === 'error').length,
      warning: findings.filter((finding) => finding.severity === 'warning').length,
    };
    return {
      document: doc,
      summary: `check_conveyor: ${conveyors.length} conveyor(s), ${chutes.length} chute(s), ${counts.error} error(s), ${counts.warning} warning(s)${findings.length === 0 ? '' : ` (${[...new Set(findings.map((finding) => finding.code))].join(', ')})`}.`,
      affected: [],
      data: { conveyors, chutes, findings, counts },
    };
  },
});
