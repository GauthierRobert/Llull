/** `add_belt_conveyor` (gap 12 S3P-CIV-03, B-ST5): a belt conveyor of straight and curved sections with the ISO 5048 / CEMA troughed-belt capacity. */

import { powInt } from '@lib/powInt';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { analyse } from './analysis';
import { beltMassPerMetreKg, crossSection, estimateDriveKw, idlerMassPerMetreKg } from './beltMath';
import { materialHandlingEntityIds, withMaterialHandlingEntities } from './bodies';
import { refuse } from './codes';
import { inputProblem } from './conveyorInputs';
import { conveyorData, markFor } from './lookup';
import {
  BELT_WIDTHS_MM,
  MATERIAL_KEYS,
  TROUGH_ANGLES_DEG,
  conveyorsOf,
  getMaterialHandling,
  materialRow,
  withMaterialHandling,
  type ConveyorRecord,
  type ConveyorSection,
} from './model';

const round = (value: number, places: number): number => Math.round(value * powInt(10, places)) / powInt(10, places);

function sectionsOf(
  raw: ReadonlyArray<{
    kind: 'straight' | 'convex' | 'concave';
    lengthMm?: number | undefined;
    radiusMm?: number | undefined;
    angleDeg?: number | undefined;
  }>,
): ConveyorSection[] | string {
  const sections: ConveyorSection[] = [];
  for (const [index, entry] of raw.entries()) {
    if (entry.kind === 'straight') {
      if (entry.lengthMm === undefined) return `section ${index + 1}: a straight needs lengthMm`;
      sections.push({ kind: 'straight', lengthMm: entry.lengthMm });
    } else {
      if (entry.radiusMm === undefined || entry.angleDeg === undefined)
        return `section ${index + 1}: a ${entry.kind} curve needs radiusMm and angleDeg`;
      sections.push({ kind: 'curve', curve: entry.kind, radiusMm: entry.radiusMm, angleDeg: entry.angleDeg });
    }
  }
  return sections;
}

/**
 * @affects systems.materialHandling.conveyors[id] (a second call with the same mark replaces that conveyor) + derived read-only bodies `<id>/stringer`, `/belt`, `/idlers`, `/head`, `/tail`, `/drive`
 * @invariant the record keeps inputs only; the path, the loaded cross-section (trapezoid + circular surcharge segment), the capacity Q = 3.6 A v rho cos(slope) and the head trajectory are derived whenever read; ports: inlet at the tail, discharge at the head
 * @failure non-mm document -> CNV_UNITS_UNSUPPORTED; belt width not in the ISO 251 / CEMA tables -> CNV_WIDTH_INVALID; unknown material / trough angle / non-positive numbers -> CNV_PARAM_INVALID; unusable section or slope -> CNV_PATH_INVALID; findings (CNV_INCLINE, CNV_CONVEX_RADIUS, CNV_CONCAVE_RADIUS, CNV_CAPACITY) are warnings in data.findings, the conveyor is still created
 */
export const addBeltConveyor = defineCommand({
  name: 'add_belt_conveyor',
  description:
    'Add a belt conveyor (bulk material handling) from the tail to the head: start = the top of the belt at the tail pulley (mm), headingDeg = plan direction from +X, startSlopeDeg = slope of the first section (degrees above horizontal; negative = downhill), ' +
    'sections = the path in order: { kind: "straight", lengthMm } and vertical curves { kind: "concave" | "convex", radiusMm, angleDeg } (concave = sag, the slope increases by angleDeg; convex = crest, the slope decreases; tangent-continuous). ' +
    'beltWidthMm is a standard width (ISO 251: 300 400 500 650 800 1000 1200 1400 1600 1800 2000 2200 2400; CEMA: 457 610 762 914 1067 1219 1372 1524 1829 2134 2438), troughDeg the 3-roll troughing angle (0 20 25 30 35 45, default 35), idlerSpacingMm / returnIdlerSpacingMm the carry / return idler pitch (1200 / 3000). ' +
    'The loaded cross-section is the ISO 5048 / DIN 22101 form (loaded width b = 0.9 B - 50 mm developed over the middle roll l3 of the ISO idler table and two wings: trapezoid A2 plus the surcharge parabola A1 = top^2 tan(theta) / 6) and the capacity Q = 3.6 A v rho k t/h with the ISO inclination factor k = 1 - (A1 / A)(1 - k1) at the steepest slope, with the material (coal, iron_ore, limestone, gravel, sand, grain: density, surcharge angle and maximum inclination are named project defaults; densityKgM3 and surchargeDeg override them). ' +
    'Head / tail pulley diameters, belt speed (default 2.5 m/s) and drive power (default: DIN 22101 style estimate, driveKw to override) complete it. requiredTph adds CNV_CAPACITY when the capacity falls short; tensionN adds CNV_CONCAVE_RADIUS when a sag radius is below the belt lift-off radius T / (m_belt g cos slope) (belt mass only, steepest slope of the curve); CNV_INCLINE (slope above the material maximum), CNV_CONVEX_RADIUS (crest below the minimum radius) and CNV_SLOPE_SURCHARGE (slope reaching the surcharge angle) are always checked. Inputs are bounded (CNV_PARAM_INVALID): carry pitch 300..6000 mm, return pitch 1000..10000 mm, speed 0.1..12 m/s, pulleys 100..5000 mm, total path at most 5000000 mm. A mark must be free or the mark of the conveyor to replace; it may not be the id of another conveyor (CNV_MARK_DUPLICATE); the default is the first free CV-<n>. ' +
    'The conveyor is a derived body (frame, troughed belt, idler stations, pulleys, drive; read-only), a clash body, an IfcBuildingElementProxy BELT_CONVEYOR in export_ifc and lines of quantity_takeoff (beltConveyor.*: path m, belt m / m2, idler sets, pulleys, drive). Ports: inlet at the tail, discharge at the head (returned in data.ports). ' +
    'Returns id, mark, lengthMm, riseMm, maxSlopeDeg, crossSection, capacity { tph, m3h }, ports, headPulley, findings[], bodyIds, replaced.',
  params: z.object({
    mark: z.string().min(1).optional().describe('Conveyor tag (default CV-<n>); an existing mark replaces that conveyor.'),
    start: z.tuple([z.number(), z.number(), z.number()]).describe('Top of the belt at the tail pulley [x, y, z], mm.'),
    headingDeg: z.number().optional().describe('Plan direction of travel, degrees counter-clockwise from +X. Default 0.'),
    startSlopeDeg: z.number().optional().describe('Slope of the first section, degrees above horizontal. Default 0.'),
    sections: z
      .array(
        z.object({
          kind: z
            .enum(['straight', 'concave', 'convex'])
            .describe('straight, or a vertical curve: concave (sag, slope increases) or convex (crest, slope decreases).'),
          lengthMm: z.number().positive().optional().describe('Straight length along the belt, mm (kind straight).'),
          radiusMm: z.number().positive().optional().describe('Curve radius, mm (concave / convex).'),
          angleDeg: z.number().positive().optional().describe('Curve angle: the slope change, degrees (concave / convex).'),
        }),
      )
      .min(1)
      .max(500)
      .describe('The path in travel order.'),
    beltWidthMm: z.number().positive().describe('Standard belt width, mm (ISO 251 or CEMA series, see the description).'),
    troughDeg: z.number().optional().describe('Troughing angle of the 3-roll idler set: 0 (flat), 20, 25, 30, 35 or 45. Default 35.'),
    idlerSpacingMm: z.number().positive().optional().describe('Carry idler pitch, mm (300..6000). Default 1200.'),
    returnIdlerSpacingMm: z.number().positive().optional().describe('Return idler pitch, mm (1000..10000). Default 3000.'),
    headPulleyDiameterMm: z.number().positive().optional().describe('Head pulley diameter, mm. Default 0.8 x belt width, at least 400.'),
    tailPulleyDiameterMm: z.number().positive().optional().describe('Tail pulley diameter, mm. Default 0.8 x the head pulley.'),
    beltSpeedMs: z.number().positive().optional().describe('Belt speed, m/s. Default 2.5.'),
    material: z
      .enum(MATERIAL_KEYS)
      .optional()
      .describe('Conveyed material (default coal): sets the density, surcharge angle and maximum inclination.'),
    densityKgM3: z.number().positive().optional().describe('Bulk density, kg/m3 (default: the material).'),
    surchargeDeg: z
      .number()
      .min(0)
      .max(45)
      .optional()
      .describe('Surcharge angle of the load on the moving belt, degrees (default: the material).'),
    driveKw: z.number().min(0).optional().describe('Installed drive power, kW (default: the estimate from friction and lift).'),
    requiredTph: z.number().positive().optional().describe('Design throughput, t/h: CNV_CAPACITY when the capacity is below it.'),
    tensionN: z.number().positive().optional().describe('Belt tension at the curves, N: enables the concave radius (lift-off) check.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'add_belt_conveyor', code, reason, [], paths);
    if (doc.units !== 'mm') return fail('CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    if (!BELT_WIDTHS_MM.includes(params.beltWidthMm))
      return fail('CNV_WIDTH_INVALID', `${params.beltWidthMm} mm is not a standard belt width`, ['beltWidthMm']);
    const troughDeg = params.troughDeg ?? 35;
    if (!(TROUGH_ANGLES_DEG as readonly number[]).includes(troughDeg))
      return fail('CNV_PARAM_INVALID', `troughing angle ${troughDeg} is not one of 0, 20, 25, 30, 35, 45`, ['troughDeg']);
    const sections = sectionsOf(params.sections);
    if (typeof sections === 'string') return fail('CNV_PARAM_INVALID', sections, ['sections']);
    const material = materialRow(params.material ?? 'coal');
    if (material === undefined) return fail('CNV_PARAM_INVALID', `unknown material ${params.material}`, ['material']);
    const problem = inputProblem(params, sections);
    if (problem !== null) return fail('CNV_PARAM_INVALID', problem.reason, [problem.path]);
    const slice = getMaterialHandling(doc);
    const marked = markFor(conveyorsOf(slice), params.mark, 'CV');
    if ('conflict' in marked) return fail('CNV_MARK_DUPLICATE', marked.conflict, ['mark']);
    const existing = marked.existing;
    const id = existing?.id ?? nextId('conv');
    const mark = marked.mark;
    const head = params.headPulleyDiameterMm ?? Math.max(400, Math.round((params.beltWidthMm * 0.8) / 10) * 10);
    const base: ConveyorRecord = {
      id,
      mark,
      origin: params.start,
      headingDeg: params.headingDeg ?? 0,
      startSlopeDeg: params.startSlopeDeg ?? 0,
      sections,
      beltWidthMm: params.beltWidthMm,
      troughDeg,
      idlerSpacingMm: params.idlerSpacingMm ?? 1200,
      returnIdlerSpacingMm: params.returnIdlerSpacingMm ?? 3000,
      headPulleyDiameterMm: head,
      tailPulleyDiameterMm: params.tailPulleyDiameterMm ?? Math.round((head * 0.8) / 10) * 10,
      beltSpeedMs: params.beltSpeedMs ?? 2.5,
      material: material.key,
      densityKgM3: params.densityKgM3 ?? material.densityKgM3,
      surchargeDeg: params.surchargeDeg ?? material.surchargeDeg,
      driveKw: params.driveKw ?? 0,
      ...(params.requiredTph === undefined ? {} : { requiredTph: params.requiredTph }),
      ...(params.tensionN === undefined ? {} : { tensionN: params.tensionN }),
    };
    const probe = analyse(base);
    if ('problem' in probe) return fail('CNV_PATH_INVALID', probe.problem, ['sections']);
    const section = crossSection(base.beltWidthMm, base.troughDeg, base.surchargeDeg);
    const record: ConveyorRecord =
      params.driveKw !== undefined
        ? base
        : {
            ...base,
            driveKw: round(
              estimateDriveKw(
                probe.path.lengthMm / 1000,
                probe.path.riseMm / 1000,
                base.beltSpeedMs,
                beltMassPerMetreKg(base.beltWidthMm),
                section.areaMm2 * 1e-6 * base.densityKgM3,
                idlerMassPerMetreKg(base.beltWidthMm, base.idlerSpacingMm, base.returnIdlerSpacingMm),
              ),
              1,
            ),
          };
    const analysis = analyse(record);
    if ('problem' in analysis) return fail('CNV_PATH_INVALID', analysis.problem, ['sections']);
    const next0 = withMaterialHandling(doc, {
      ...slice,
      conveyors: { ...slice.conveyors, [id]: record },
      conveyorOrder: existing === undefined ? [...slice.conveyorOrder, id] : slice.conveyorOrder,
    });
    const next = withMaterialHandlingEntities(next0);
    const bodyIds = [...materialHandlingEntityIds(next)].filter((entityId) => entityId.startsWith(`${id}/`)).sort();
    const data = conveyorData(analysis);
    return {
      document: next,
      summary:
        `${existing === undefined ? 'Added' : 'Replaced'} belt conveyor ${mark} (${id}): ${Math.round(analysis.path.lengthMm)} mm long, rise ${Math.round(analysis.path.riseMm)} mm, belt ${record.beltWidthMm} mm troughed ${record.troughDeg} degrees at ${record.beltSpeedMs} m/s, ` +
        `${+analysis.capacity.tph.toFixed(1)} t/h of ${record.material}, drive ${record.driveKw} kW` +
        `${analysis.findings.length > 0 ? `; ${analysis.findings.map((finding) => finding.code).join(', ')}` : ''}.`,
      affected: [id, ...bodyIds],
      data: { ...data, bodyIds, replaced: existing !== undefined },
    };
  },
});
