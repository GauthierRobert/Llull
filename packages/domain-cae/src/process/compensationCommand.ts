/** springback_compensation: tool radius and overbend angle that give a target bend after springback (PHY-16 FR-PRC-03, 04; TR-PRC-03, 10). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import {
  isMaterialFailure,
  poissonSchema,
  resolveMaterial,
  sheetMaterialSchema,
  sheetMaterialSpec,
  stressStateSchema,
} from './bendMaterial';
import { refusePrc } from './codes';
import { isBendsRefusal, sheetBendsOf } from './sheetBends';
import { materialEcho } from './springbackCommand';
import { compensationRow, geometryProblem, METHOD, PROVENANCE, REVIEW_REASON } from './springbackRows';

interface Target {
  readonly bendId?: string;
  readonly formedRadius: number;
  readonly formedAngleDeg: number;
}

/**
 * @affects none; data = { rows[] CompensationRow { bendId?, thickness, targetRadius, targetAngleDeg, toolRadius, toolAngleDeg, overbendDeg, regime, u,
 *   formedRadius, formedAngleDeg (forward check of the tool values) }, partId?, inputs, method, warnings[], unverified, reviewRequired, provenance }
 * @invariant bends are read only through execute('flat_pattern'); rows are keyed by the 07 bend id; the forward springback of toolRadius / toolAngleDeg
 *   reproduces the target to 1e-9; hems and zero-radius bends are left out of the rows with a PRC_BEND_OUTSIDE_MODEL warning; a target below the search floor or that does not converge has null tool values, regime unreachable, a reason and PRC_TARGET_UNREACHABLE; R_f Y/(E T) >= 1/2 rows carry PRC_COMPENSATION_ILL_CONDITIONED; the part is never modified
 * @failure neither id nor targets -> PRC_NO_BENDS; part without bends / not a sheet part -> PRC_NO_BENDS; 07 plugin missing -> PRC_SHEET_METAL_UNAVAILABLE;
 *   material errors -> PRC_MATERIAL_INPUT_MISSING / PRC_UNIT_INVALID / PRC_POISSON_MISSING; bad thickness, target radius or angle (or a thickness that
 *   disagrees with the 07 rule) -> PRC_GEOMETRY_INVALID (refusals, unchanged doc)
 */
export const springbackCompensation = defineCommand({
  name: 'springback_compensation',
  description:
    'Press-brake compensation: the tool (inside) radius and the tool bend angle that give a TARGET formed bend after springback, for an elastic-perfectly plastic sheet in pure ' +
    'bending (the model of springback_calc; no hardening or thinning). Give a sheet-metal part id (every bend of its flat_pattern is a target: its inside radius and angle, keyed ' +
    'by bend id) and / or explicit targets [{ formedRadius_mm, formedAngle_deg }]. material carries E and yield each with unit and source (or recordId + yieldProperty of a material ' +
    'record) and thickness_mm (required for targets; for a part it defaults to the 07 rule thickness). Lengths mm, angles degrees. Returns data.rows[] { bendId?, toolRadius, toolAngleDeg, ' +
    'overbendDeg = toolAngleDeg - target angle, regime, illConditioned, formedRadius / formedAngleDeg (forward check) }, inputs with sources, warnings, unverified, reviewRequired. Hems and sharp bends are left out (PRC_BEND_OUTSIDE_MODEL warning); a target with no tool radius has ' +
    'null tool values and PRC_TARGET_UNREACHABLE; a tool radius near the elastic limit gets PRC_COMPENSATION_ILL_CONDITIONED. The result is computed by llull, not approved: review it before it drives tooling. Next: check_process, or the FE route for hardening materials.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    id: z
      .string()
      .optional()
      .describe(
        'Id of a sheet-metal part (add_sheet_metal_base): every bend of its flat pattern becomes a target (formed radius = inside radius, formed angle = bend angle).',
      ),
    targets: z
      .array(
        z.object({
          formedRadius_mm: z.number().describe('Wanted inside radius after springback, millimetres, > 0.'),
          formedAngle_deg: z.number().describe('Wanted bend angle after springback, degrees, in (0, 180].'),
        }),
      )
      .optional()
      .describe('Explicit target bends (used with material.thickness_mm). May be combined with id.'),
    material: sheetMaterialSchema.describe(
      'Sheet thickness, E and the yield of the bent condition (explicit with sources, or a material record).',
    ),
    nu: poissonSchema.optional(),
    stressState: stressStateSchema,
  }),
  run: (doc, params, ctx): CommandResult => {
    const command = 'springback_compensation';
    const explicit = params.targets ?? [];
    if (params.id === undefined && explicit.length === 0)
      return refusePrc(doc, command, 'PRC_NO_BENDS', 'give a sheet-metal part id or at least one target', [], ['id']);
    const sheet = params.id === undefined ? null : sheetBendsOf(doc, ctx, command, params.id);
    if (sheet !== null && isBendsRefusal(sheet)) return sheet;
    const given = params.material.thickness_mm;
    const thickness = given ?? sheet?.thickness ?? null;
    if (thickness === null)
      return refusePrc(
        doc,
        command,
        'PRC_GEOMETRY_INVALID',
        'thickness_mm is required with explicit targets',
        [],
        ['material.thickness_mm'],
      );
    if (sheet !== null && sheet.thickness !== null && given !== undefined && Math.abs(given - sheet.thickness) > 1e-9 * sheet.thickness)
      return refusePrc(
        doc,
        command,
        'PRC_GEOMETRY_INVALID',
        `thickness_mm ${given} disagrees with the sheet rule thickness ${sheet.thickness} mm`,
        [sheet.partId],
        ['material.thickness_mm'],
      );
    const targets: Target[] = [
      ...(sheet?.bends ?? []).map((bend) => ({ bendId: bend.id, formedRadius: bend.insideRadius, formedAngleDeg: bend.angleDeg })),
      ...explicit.map((target) => ({ formedRadius: target.formedRadius_mm, formedAngleDeg: target.formedAngle_deg })),
    ];
    if (targets.length === 0)
      return refusePrc(
        doc,
        command,
        'PRC_NO_BENDS',
        `every bend of '${params.id}' is a hem or a sharp bend (PRC_BEND_OUTSIDE_MODEL): nothing to compensate`,
        params.id === undefined ? [] : [params.id],
        ['id'],
      );
    for (const [index, target] of targets.entries()) {
      const problem = geometryProblem({ thickness, insideRadius: target.formedRadius, angleDeg: target.formedAngleDeg });
      if (problem !== null)
        return refusePrc(
          doc,
          command,
          'PRC_GEOMETRY_INVALID',
          `target ${index}: ${problem.message}`,
          [],
          [`targets.${index}`, problem.path],
        );
    }
    const spec = sheetMaterialSpec(params.material, params.nu);
    if ('path' in spec) return refusePrc(doc, command, spec.code, spec.message, [], [spec.path]);
    const material = resolveMaterial(doc, ctx, spec, params.stressState);
    if (isMaterialFailure(material)) return refusePrc(doc, command, material.code, material.message, [], [material.path]);
    const rows = targets.map((target) => compensationRow(target, thickness, material, target.bendId));
    const warnings = [
      ...(sheet?.outside ?? []).map((bend) => ({
        code: 'PRC_BEND_OUTSIDE_MODEL',
        severity: 'warn',
        ids: [bend.id],
        message: `${bend.reason === 'hem' ? 'hem' : 'sharp bend'}: pure-bending springback not applicable, bend left out`,
      })),
      ...rows
        .filter((row) => row.regime === 'unreachable')
        .map((row) => ({
          code: 'PRC_TARGET_UNREACHABLE',
          severity: 'warn',
          ids: row.bendId === undefined ? [] : [row.bendId],
          message: `target R_f ${row.targetRadius} mm has no tool radius (${row.reason})`,
        })),
      ...rows
        .filter((row) => row.illConditioned)
        .map((row) => ({
          code: 'PRC_COMPENSATION_ILL_CONDITIONED',
          severity: 'warn',
          ids: row.bendId === undefined ? [] : [row.bendId],
          message: `target R_f ${row.targetRadius} mm is near the elastic limit (R_f Y/(E T) >= 0.5): the tool radius is very sensitive to Y and E`,
        })),
    ];
    const data = {
      rows,
      ...(sheet === null ? {} : { partId: sheet.partId }),
      lengthUnit: 'mm',
      angleUnit: 'deg',
      inputs: materialEcho(material),
      method: METHOD,
      warnings,
      unverified: material.unverified,
      unverifiedReasons: material.unverifiedReasons,
      reviewRequired: true,
      reviewReason: REVIEW_REASON,
      provenance: PROVENANCE,
    };
    const first = rows[0];
    const lead =
      first === undefined || first.toolRadius === null
        ? ''
        : ` First: tool R_i ${first.toolRadius} mm, tool angle ${first.toolAngleDeg} deg (overbend ${first.overbendDeg} deg).`;
    return report(
      doc,
      `springback_compensation: ${rows.length} bend(s), T ${thickness} mm, ${material.stressState}, ${warnings.length} warning(s).${lead}${material.unverified ? ' Unverified inputs.' : ''} Not approved: review required.`,
      data,
    );
  },
});
