/** `add_transfer_chute` (gap 12 S3P-CIV-03): a hood / spoon from a conveyor head to a receiving conveyor or point, following the discharge trajectory. */

import { powInt } from '@lib/powInt';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { analyseChute } from './analysis';
import { materialHandlingEntityIds, withMaterialHandlingEntities } from './bodies';
import { refuse } from './codes';
import { findConveyor, markFor } from './lookup';
import { chutesOf, getMaterialHandling, withMaterialHandling, type ChuteRecord } from './model';

const round = (value: number, places: number): number => Math.round(value * powInt(10, places)) / powInt(10, places);

/**
 * @affects systems.materialHandling.chutes[id] (a second call with the same mark replaces that chute) + derived read-only body `<id>/hood`
 * @invariant the stream is the head discharge trajectory (conveyor_trajectory) from the release point down to the receiver level, then a spoon to the target; the chute follows its conveyors (re-derived when either moves); drop = head belt surface minus the receiver level; impact angle = angle of the landing velocity to the receiver surface
 * @failure unknown from / receiver conveyor -> CHT_CONVEYOR_UNKNOWN / CHT_RECEIVER_UNKNOWN; receiver above the release point -> CHT_TARGET_ABOVE; no or two receivers / non-positive sizes -> CHT_PARAM_INVALID; non-mm -> CNV_UNITS_UNSUPPORTED; CHT_DROP_HEIGHT, CHT_IMPACT_ANGLE, CHT_TARGET_OFFSET are warnings in data.findings
 */
export const addTransferChute = defineCommand({
  name: 'add_transfer_chute',
  description:
    'Add a transfer chute from the discharge (head) of a conveyor to a receiving conveyor (to.conveyor, landing alongMm along its path, default its tail inlet) or to a point (to.point = [x, y, z] mm, a bin or hopper). The chute follows the parabolic discharge stream of the head (conveyor_trajectory: CEMA release point, then a projectile) ' +
    'down to the receiver level and a spoon on to the target: a rectangular hood widthMm x depthMm (default belt width + 100 mm, 400 mm). Returns the drop height (head belt surface to receiver level), the impact angle of the stream on the receiver surface, the offset of the free landing from the target, the stream points, ' +
    'findings (CHT_DROP_HEIGHT above maxDropMm, default 3000; CHT_IMPACT_ANGLE above maxImpactDeg, default 60; CHT_TARGET_OFFSET when the free landing is further than the chute width) and the body id. The chute is a derived body, a clash body (it never clashes with its own conveyors), an IfcBuildingElementProxy TRANSFER_CHUTE in export_ifc and a takeoff line (transferChute.*).',
  params: z.object({
    from: z.string().min(1).describe('Id or mark of the conveyor whose head discharges into the chute.'),
    to: z
      .object({
        conveyor: z.string().min(1).optional().describe('Receiving conveyor id or mark.'),
        alongMm: z
          .number()
          .min(0)
          .optional()
          .describe('Distance along the receiving conveyor where the stream lands, mm (default 0: its tail inlet).'),
        point: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Target point [x, y, z], mm (bin or hopper).'),
      })
      .describe('The receiver: a conveyor (with alongMm) or a point, exactly one.'),
    mark: z.string().min(1).optional().describe('Chute tag (default TC-<n>); an existing mark replaces that chute.'),
    widthMm: z.number().positive().optional().describe('Chute width, mm. Default the belt width + 100.'),
    depthMm: z.number().positive().optional().describe('Chute section depth, mm. Default 400.'),
    maxDropMm: z.number().positive().optional().describe('Largest acceptable drop, mm (CHT_DROP_HEIGHT). Default 3000.'),
    maxImpactDeg: z
      .number()
      .positive()
      .optional()
      .describe('Largest acceptable angle of the stream to the receiver surface, degrees (CHT_IMPACT_ANGLE). Default 60.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'add_transfer_chute', code, reason, [], paths);
    if (doc.units !== 'mm') return fail('CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    const slice = getMaterialHandling(doc);
    const source = findConveyor(slice, params.from);
    if (source === undefined) return fail('CHT_CONVEYOR_UNKNOWN', `no conveyor ${params.from}`, ['from']);
    if ((params.to.conveyor === undefined) === (params.to.point === undefined))
      return fail('CHT_PARAM_INVALID', 'give exactly one receiver: to.conveyor (with alongMm) or to.point', ['to']);
    let to: ChuteRecord['to'];
    if (params.to.conveyor !== undefined) {
      const receiver = findConveyor(slice, params.to.conveyor);
      if (receiver === undefined) return fail('CHT_RECEIVER_UNKNOWN', `no conveyor ${params.to.conveyor}`, ['to', 'conveyor']);
      if (receiver.id === source.id)
        return fail('CHT_PARAM_INVALID', `the receiver ${receiver.mark} is the discharging conveyor itself`, ['to', 'conveyor']);
      to = { conveyor: receiver.id, alongMm: params.to.alongMm ?? 0 };
    } else to = { point: params.to.point as readonly [number, number, number] };
    const marked = markFor(chutesOf(slice), params.mark, 'TC');
    if ('conflict' in marked) return fail('CNV_MARK_DUPLICATE', marked.conflict, ['mark']);
    const existing = marked.existing;
    const id = existing?.id ?? nextId('chute');
    const record: ChuteRecord = {
      id,
      mark: marked.mark,
      fromConveyor: source.id,
      to,
      widthMm: params.widthMm ?? source.beltWidthMm + 100,
      depthMm: params.depthMm ?? 400,
      maxDropMm: params.maxDropMm ?? 3000,
      maxImpactDeg: params.maxImpactDeg ?? 60,
    };
    const next0 = withMaterialHandling(doc, {
      ...slice,
      chutes: { ...slice.chutes, [id]: record },
      chuteOrder: existing === undefined ? [...slice.chuteOrder, id] : slice.chuteOrder,
    });
    const analysis = analyseChute(getMaterialHandling(next0), record);
    if ('problem' in analysis) return fail(analysis.code, analysis.problem, ['to']);
    const next = withMaterialHandlingEntities(next0);
    const bodyIds = [...materialHandlingEntityIds(next)].filter((entityId) => entityId.startsWith(`${id}/`));
    return {
      document: next,
      summary:
        `${existing === undefined ? 'Added' : 'Replaced'} transfer chute ${record.mark} (${id}) from ${source.mark}: drop ${Math.round(analysis.dropMm)} mm, impact ${+analysis.impactDeg.toFixed(1)} degrees on the receiver, free landing ${Math.round(analysis.offsetMm)} mm from the target` +
        `${analysis.findings.length > 0 ? `; ${analysis.findings.map((finding) => finding.code).join(', ')}` : ''}.`,
      affected: [id, ...bodyIds],
      data: {
        id,
        mark: record.mark,
        from: source.id,
        to,
        dropMm: round(analysis.dropMm, 1),
        impactDeg: round(analysis.impactDeg, 3),
        offsetMm: round(analysis.offsetMm, 1),
        releaseAngleDeg: round(analysis.discharge.trajectory.releaseAngleDeg, 3),
        landingSpeedMs: round(analysis.discharge.trajectory.landing.speedMs, 3),
        target: analysis.target.map((value) => round(value, 1)),
        stream: analysis.stream.map((point) => point.map((value) => round(value, 1))),
        findings: analysis.findings,
        bodyIds,
        replaced: existing !== undefined,
      },
    };
  },
});
