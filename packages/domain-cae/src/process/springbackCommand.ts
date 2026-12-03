/** springback_calc: formed radius and angle of one sheet bend after the tool is removed (PHY-16 FR-PRC-01, TR-PRC-01..02). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import {
  type BendMaterial,
  isMaterialFailure,
  poissonSchema,
  recordSchema,
  resolveMaterial,
  sourcedQuantity,
  stressStateSchema,
  tangentModulusSchema,
} from './bendMaterial';
import { refusePrc } from './codes';
import { geometryProblem, methodOf, provenanceOf, reviewReasonOf, springbackRow } from './springbackRows';

export const materialEcho = (material: BendMaterial): Record<string, unknown> => ({
  E: material.E,
  Y: material.Y,
  ...(material.nu === null ? {} : { nu: material.nu }),
  ...(material.tangent === null ? {} : { tangentModulus: material.tangent }),
  stressState: material.stressState,
});

/**
 * @affects none; data = SpringbackRow { thickness, insideRadius, angleDeg, u, regime, formedRadius, formedAngleDeg, springbackDeg, closedFormRatio,
 *   elasticLimitRadius } + { inputs (E, Y, nu with source), method, warnings[], unverified, unverifiedReasons[], reviewRequired, reviewReason, provenance }
 * @invariant R_f from the moment-curvature path; closedFormRatio = (1 - r)(4u^3 - 3u + 1) equals R_i/R_f to 1e-12 (r = E_t'/E' = 0 without tangentModulus: 4u^3 - 3u + 1); an elastic bend (R_i >= E T/(2Y)) has regime
 *   elastic, null formed values and the warning PRC_BEND_ELASTIC; nothing is defaulted
 * @failure missing / unsourced / non-positive E or yield -> PRC_MATERIAL_INPUT_MISSING; bad unit -> PRC_UNIT_INVALID; plane strain without nu ->
 *   PRC_POISSON_MISSING; tangent modulus < 0, >= E or given twice -> PRC_TANGENT_MODULUS_INVALID; T, R <= 0 or angle outside (0, 180] -> PRC_GEOMETRY_INVALID (refusals, unchanged doc)
 */
export const springbackCalc = defineCommand({
  name: 'springback_calc',
  description:
    'Predicts the formed radius and angle of a sheet bend after the tool is removed, for a sheet in pure bending: elastic-perfectly plastic by default, or with opt-in linear isotropic hardening sigma = Y + E_t (eps - Y/E) when tangentModulus (unit + source) or material.tangentProperty is given ' +
    '(then R_i/R_f = (1 - r)(4u^3 - 3u + 1) with r = Etp/Ep, the effective tangent over the effective modulus: E_t/E uniaxial; plane strain Etp = Ep Hp/(Ep + Hp), Hp = 4H/3, H = E E_t/(E - E_t), Ep = E/(1 - nu^2); 0 <= E_t < E, no default; no thinning, no Bauschinger effect). Lengths in mm, the angle the tool bends through in degrees, E and yield each with a unit and a source (or a material record with an E model ' +
    'and the named yield property); there is no default for any material value. Returns data { regime, u = R_i Y/(E T), formedRadius (mm), formedAngleDeg, springbackDeg, ' +
    'closedFormRatio = R_i/R_f from (1 - r)(4u^3 - 3u + 1), elasticLimitRadius = E T/(2Y), inputs with sources, warnings, unverified, reviewRequired }. regime elastic (R_i >= E T/(2Y)) ' +
    'means the bend never yields and springs fully back: formed values are null and PRC_BEND_ELASTIC is reported. plane_strain uses E/(1 - nu^2) and 2Y/sqrt(3) and needs nu. ' +
    'Result is computed by llull, not approved. Next: springback_compensation for the tool radius and angle that give a target bend, check_process for a sheet part, or the FE route (fe_springback_report) for other hardening laws.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    inputs: z
      .object({
        thickness_mm: z.number().describe('Sheet thickness T in millimetres, > 0.'),
        insideRadius_mm: z.number().describe('Inside bend radius R_i of the tool in millimetres, > 0.'),
        angle_deg: z.number().describe('Angle the sheet is bent through by the tool, degrees, in (0, 180].'),
        E: sourcedQuantity("Young's modulus")
          .optional()
          .describe('Young modulus with unit and source. Give E and yield together, or material.'),
        yield: sourcedQuantity('Yield strength of the sheet condition that is bent')
          .optional()
          .describe('Yield strength with unit and source.'),
        material: recordSchema
          .optional()
          .describe('Alternative to E and yield: read E and the named yield property from this material record.'),
        tangentModulus: tangentModulusSchema,
        nu: poissonSchema.optional(),
        stressState: stressStateSchema,
      })
      .describe('Bend geometry, material and stress state.'),
  }),
  run: (doc, { inputs }, ctx): CommandResult => {
    const command = 'springback_calc';
    const geometry = { thickness: inputs.thickness_mm, insideRadius: inputs.insideRadius_mm, angleDeg: inputs.angle_deg };
    const problem = geometryProblem(geometry);
    if (problem !== null) return refusePrc(doc, command, 'PRC_GEOMETRY_INVALID', problem.message, [], [`inputs.${problem.path}`]);
    const spec = {
      E: inputs.E,
      yield: inputs.yield,
      nu: inputs.nu,
      tangentModulus: inputs.tangentModulus,
      ...(inputs.material === undefined ? {} : { record: inputs.material }),
    };
    const material = resolveMaterial(doc, ctx, spec, inputs.stressState);
    if (isMaterialFailure(material))
      return refusePrc(doc, command, material.code, material.message, [], [`inputs.${material.path.replace(/^material\./, '')}`]);
    const row = springbackRow(geometry, material);
    const warnings =
      row.regime === 'elastic'
        ? [
            {
              code: 'PRC_BEND_ELASTIC',
              severity: 'warn',
              message: `R_i ${row.insideRadius} mm >= E T/(2Y) = ${row.elasticLimitRadius} mm: the bend does not yield and springs fully back`,
            },
          ]
        : [];
    const data = {
      ...row,
      lengthUnit: 'mm',
      angleUnit: 'deg',
      inputs: materialEcho(material),
      method: methodOf(material),
      warnings,
      unverified: material.unverified,
      unverifiedReasons: material.unverifiedReasons,
      reviewRequired: true,
      reviewReason: reviewReasonOf(material),
      provenance: provenanceOf(material),
    };
    const result =
      row.regime === 'elastic'
        ? `elastic (u ${row.u} >= 0.5, R_i >= ${row.elasticLimitRadius} mm): PRC_BEND_ELASTIC, full springback`
        : `R_i ${row.insideRadius} mm -> R_f ${row.formedRadius} mm, ${row.angleDeg} deg -> ${row.formedAngleDeg} deg (springback ${row.springbackDeg} deg), u ${row.u}`;
    return report(
      doc,
      `springback_calc: T ${row.thickness} mm, ${material.stressState}: ${result}.${material.unverified ? ' Unverified inputs.' : ''} Not approved: review required.`,
      data,
    );
  },
});
