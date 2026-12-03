/** `conveyor_trajectory` (gap 12 S3P-CIV-03): the parabolic discharge of a conveyor head as world points (CEMA release point, then a projectile). Read only. */

import { powInt } from '@lib/powInt';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { analyse, headDischarge } from './analysis';
import { refuse } from './codes';
import { findConveyor } from './lookup';
import { getMaterialHandling } from './model';

const round = (value: number, places: number): number => Math.round(value * powInt(10, places)) / powInt(10, places);

/**
 * @affects none
 * @invariant the release point lies on the head pulley circle where v^2 / R = g cos(angle) (at the belt tangent point when v^2 / (g R) >= cos(slope)); the landing speed^2 = v^2 + 2 g (drop of the stream); pure query
 * @failure non-mm document -> CNV_UNITS_UNSUPPORTED; unknown conveyor -> CNV_UNKNOWN; a target above the release point -> CHT_TARGET_ABOVE
 */
export const conveyorTrajectory = defineCommand({
  name: 'conveyor_trajectory',
  annotations: { readOnly: true, idempotent: true },
  description:
    'The material trajectory at the head pulley of a conveyor (CEMA): the load leaves the pulley where gravity towards its centre falls to the centripetal acceleration, cos(angle) = v^2 / (g r) measured from the vertical above the pulley centre (at the belt tangent point for a fast belt), ' +
    'then flies as a projectile with the tangent velocity. The release is evaluated at the load centroid, r = R + belt thickness + half the load depth. Returns the release angle, the release point, the points down to the level reached after dropMm below the head belt level (default 1000) or to the world elevation targetZMm, the landing speed and the angle of the landing velocity below horizontal. ' +
    'Points are world mm in the vertical plane of the conveyor heading, uniform in time. Use it to place or check a transfer chute (add_transfer_chute).',
  params: z.object({
    conveyor: z.string().min(1).describe('Conveyor id or mark.'),
    dropMm: z
      .number()
      .positive()
      .optional()
      .describe('Vertical drop below the head belt surface, mm (default 1000). Ignored when targetZMm is given.'),
    targetZMm: z.number().optional().describe('World elevation to follow the stream down to, mm.'),
    samples: z.number().int().min(2).max(200).optional().describe('Number of intervals of the sampled path (default 24).'),
  }),
  run: (doc, params): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'conveyor_trajectory', 'CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    const record = findConveyor(getMaterialHandling(doc), params.conveyor);
    if (record === undefined) return refuse(doc, 'conveyor_trajectory', 'CNV_UNKNOWN', `no conveyor ${params.conveyor}`, [], ['conveyor']);
    const analysis = analyse(record);
    if ('problem' in analysis) return refuse(doc, 'conveyor_trajectory', 'CNV_PATH_INVALID', analysis.problem, [record.id]);
    const headTop = analysis.path.stations[analysis.path.stations.length - 1]?.point[2] ?? analysis.headCentre[2];
    const targetZ = params.targetZMm ?? headTop - (params.dropMm ?? 1000);
    const discharge = headDischarge(analysis, targetZ, params.samples ?? 24);
    if (discharge === null)
      return refuse(
        doc,
        'conveyor_trajectory',
        'CHT_TARGET_ABOVE',
        `the level ${Math.round(targetZ)} mm is above the release point of the stream`,
        [record.id],
        ['targetZMm'],
      );
    const { trajectory } = discharge;
    return {
      document: doc,
      summary: `${record.mark}: release at ${+trajectory.releaseAngleDeg.toFixed(2)} degrees from the vertical (${trajectory.tangentRelease ? 'at the belt tangent point' : 'after wrapping the pulley'}), lands ${Math.round(Math.hypot(discharge.landing[0] - discharge.release[0], discharge.landing[1] - discharge.release[1]))} mm further at ${+trajectory.landing.speedMs.toFixed(2)} m/s, ${+trajectory.landing.angleDeg.toFixed(1)} degrees below horizontal.`,
      affected: [],
      data: {
        conveyor: record.id,
        releaseAngleDeg: round(trajectory.releaseAngleDeg, 4),
        tangentRelease: trajectory.tangentRelease,
        release: discharge.release.map((value) => round(value, 1)),
        landing: discharge.landing.map((value) => round(value, 1)),
        landingSpeedMs: round(trajectory.landing.speedMs, 4),
        landingAngleDeg: round(trajectory.landing.angleDeg, 3),
        flightTimeS: round(trajectory.landing.timeS, 4),
        points: discharge.points.map((point) => point.map((value) => round(value, 1))),
      },
    };
  },
});
