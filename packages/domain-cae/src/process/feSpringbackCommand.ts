/** fe_springback_report: formed and released radius / angle of a bent fibre read from a solved form + release nonlinear case (PHY-16 §5.2, FR-PRC-02). */

import { defineCommand, vec3, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { NonlinearSettings } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { toMetres } from '@core/model/units';
import { analysisLengthMetres } from '../shared/defaults';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';
import { multiplierHistory } from '../nonlinear/history';
import { isRefusal, nonlinearCase } from '../nonlinear/settings';
import { stepOfLoadCase } from '../results/fields';
import {
  isMaterialFailure,
  poissonSchema,
  recordSchema,
  resolveMaterial,
  sourcedQuantity,
  stressStateSchema,
  tangentModulusSchema,
} from './bendMaterial';
import { refusePrc } from './codes';
import { fibreNodes, fibreParts, fitDeformed, MIN_FIBRE_NODES } from './feSpringback';
import { airBendFromFits } from './feSpringbackAirBend';
import { springbackData } from './feSpringbackData';
import { toolContact } from './feSpringbackContact';

const COMMAND = 'fe_springback_report';

/** The unit normal source: the explicit planeNormal, else the rotation axis of the form step. */
function normalOf(
  nonlinear: NonlinearSettings,
  formStep: string,
  explicit: Vec3 | undefined,
): { readonly normal: Vec3; readonly source: string } | null {
  if (explicit !== undefined) return { normal: explicit, source: 'planeNormal' };
  const control = nonlinear.steps[formStep]?.control;
  return control?.kind === 'rotation' ? { normal: control.axis, source: `rotation axis of step '${formStep}'` } : null;
}

interface InputProblem {
  readonly message: string;
  readonly path: string;
}

/** The first problem of the steps, fibre, plane normal and thickness of a request, or null. */
function inputProblem(
  nonlinear: NonlinearSettings,
  params: {
    readonly formStep: string;
    readonly releaseStep: string;
    readonly fibre: { readonly from: Vec3; readonly to: Vec3; readonly tolerance: number };
    readonly planeNormal?: Vec3 | undefined;
    readonly closedForm?: { readonly thickness_mm: number } | undefined;
  },
): InputProblem | null {
  const { formStep, releaseStep, fibre } = params;
  if (!nonlinear.stepOrder.includes(formStep)) return { message: `no step '${formStep}'`, path: 'formStep' };
  if (!nonlinear.stepOrder.includes(releaseStep)) return { message: `no step '${releaseStep}'`, path: 'releaseStep' };
  if (nonlinear.stepOrder.indexOf(releaseStep) <= nonlinear.stepOrder.indexOf(formStep))
    return { message: `releaseStep '${releaseStep}' must come after formStep '${formStep}'`, path: 'releaseStep' };
  for (const between of nonlinear.stepOrder.slice(nonlinear.stepOrder.indexOf(formStep) + 1, nonlinear.stepOrder.indexOf(releaseStep))) {
    const kind = nonlinear.steps[between]?.control.kind;
    if (kind === 'rotation' || kind === 'displacement')
      return {
        message: `step '${between}' between formStep and releaseStep is a ${kind} drive: the formed state would not be the one released`,
        path: 'releaseStep',
      };
  }
  const control = nonlinear.steps[releaseStep]?.control;
  if (control?.kind === 'rotation')
    return { message: `releaseStep '${releaseStep}' still prescribes a rotation: it is a drive, not a release`, path: 'releaseStep' };
  const ending = multiplierHistory(nonlinear).find((entry) => entry.stepId === releaseStep)?.end ?? {};
  if (control?.kind !== 'load' || Object.values(ending).some((value) => value !== 0))
    return {
      message: `releaseStep '${releaseStep}' must be load control with every load-case multiplier 0 at its end (the rotation / punch drive is gone, only the constraints and the remaining contact may hold the strip)`,
      path: 'releaseStep',
    };
  const span = Math.hypot(fibre.to[0] - fibre.from[0], fibre.to[1] - fibre.from[1], fibre.to[2] - fibre.from[2]);
  if (![...fibre.from, ...fibre.to, fibre.tolerance].every(Number.isFinite) || !(span > 0) || !(fibre.tolerance > 0))
    return { message: 'fibre needs finite from != to and a tolerance > 0', path: 'fibre' };
  const plane = normalOf(nonlinear, formStep, params.planeNormal);
  if (plane === null || !(Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) > 0) || !plane.normal.every(Number.isFinite))
    return {
      message: `give planeNormal (non-zero): step '${formStep}' is not a rotation step (a punch stroke), so it has no axis to take`,
      path: 'planeNormal',
    };
  const thickness = params.closedForm?.thickness_mm;
  if (thickness !== undefined && !(Number.isFinite(thickness) && thickness > 0))
    return { message: `thickness_mm ${thickness} must be positive`, path: 'closedForm.thickness_mm' };
  return null;
}

/**
 * @affects none; data = { analysisId, formStep, releaseStep, lengthUnit 'mm', angleUnit 'deg', fibre { nodes, from, to, tolerance } (document units), plane { normal, source }, toolContact { removed[], kept[] } (pairs { id, name, slave, master }), formed { radius, centre,
 *   angleDeg, residualRms, residualRelative, nodes }, released { ... }, springbackDeg = formed.angleDeg - released.angleDeg, radiusRatio = formed.radius / released.radius, closedForm | null, items[],
 *   unverified, unverifiedReasons[], reviewRequired, reviewReason, provenance }
 * @invariant read-only; every number comes from the stored results that verify against their artifact (state solved) and is never recomputed from the document; the fibre is a straight segment in the
 *   undeformed mesh, the circle is least-squares on the geometric residual (3 or more nodes, here at least 5); closedForm takes the formed fitted radius as R_i
 * @failure unknown case -> FEA_ANALYSIS_NOT_FOUND; other type -> NLS_CASE_NOT_NONLINEAR; unknown / misordered steps, bad fibre, no plane normal, bad thickness -> PRC_FE_SPRINGBACK_INPUT_INVALID;
 *   material inputs -> PRC_MATERIAL_INPUT_MISSING / PRC_UNIT_INVALID / PRC_POISSON_MISSING; unsolved case or step without stored increment -> PRC_RESULTS_MISSING; straight or non-finite fibre ->
 *   PRC_FE_SPRINGBACK_FIT_FAILED; closedForm.airBend invalid -> PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID (refusals, unchanged doc); a formed fibre tighter than the beam reaches is a
 *   warning item PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE, not a refusal
 */
export const feSpringbackReport = defineCommand({
  name: 'fe_springback_report',
  description:
    'Reads the springback of a bent strip from a SOLVED nonlinear_static case with a form step (for example add_analysis_step control.kind "rotation" of one end of a clamped plane-strain strip) and a ' +
    'later release step (the drive removed: a step of another control kind, so the end is free), or a punch stroke (a displacement-control step on the punch part, with contact pairs strip-punch / strip-die from add_contact_pair) released by a load step in which the tool contact pairs are removed (their activeSteps leave the release step out: *MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE; the punch drive is dropped by the step, so give the punch its own home constraint, e.g. a fixed top face: the drive overrides its uy during the stroke and the punch returns home in the release; the strip is then held by the case constraints and by any contact pair left active). The fibre is a straight segment { from, to, tolerance } of the UNDEFORMED mesh (document units; use the ' +
    'mid-surface of the strip): the mesh nodes within tolerance of it, ordered along it (at least 5). At the end of formStep and of releaseStep their deformed positions (mesh + stored displacement) are fitted ' +
    'by a least-squares circle in the plane normal to planeNormal (default: the rotation axis of the form step). Returns data { formed, released: { radius (mm), centre, angleDeg (angle the fibre turns ' +
    'through about the centre: for a fibre clamped at one end this is the end rotation), residualRms, residualRelative, nodes }, springbackDeg = formed.angleDeg - released.angleDeg, radiusRatio = ' +
    'formed.radius / released.radius, items[] (PRC_* codes) }. closedForm { thickness_mm, E + yield (value, unit, source) or a material record, nu, stressState } adds the pure-bending moment-curvature closed form (elastic-perfectly plastic; with closedForm.tangentModulus or material.tangentProperty, linear isotropic hardening sigma = Y + E_t (eps - Y/E), R_i/R_f = (1 - r)(4u^3 - 3u + 1), r = Etp/Ep (E_t/E uniaxial; plane strain Etp = Ep Hp/(Ep + Hp), Hp = 4H/3, H = E E_t/(E - E_t), Ep = E/(1 - nu^2)): set the FE material to the same law, e.g. isotropic linear modulusKind tangent) ' +
    'evaluated at the curvature of the fitted fibre (springback_calc takes the INSIDE radius; here R_i := formed.radius of the fibre, so give the mid-surface fibre): releasedRadius, releasedAngleDeg and the relative ' +
    'difference of the FE released radius (plane strain uses E/(1 - nu^2) and 2Y/sqrt(3); the FE yield is the 3D yield). The release step must be load control with every multiplier 0 at its end, must not leave a contact pair of a driven part (a part the form pushes or holds: displacement / rotation target, non-zero displacement constraint, loaded part; the formed strip itself excepted) active (refused otherwise; a pair of an undriven part such as a fixed die or a mandrel left active is reported as PRC_FE_SPRINGBACK_CONTACT_KEPT), and have a stored increment (outputIncrements all or last_per_step). A fully elastic release (straight fibre) gives radius null, angle 0 and PRC_FE_SPRINGBACK_RELEASED_STRAIGHT; a closedForm.stressState that does not match the plane_stress / plane_strain parts is a warning (solid parts are not judged). Data lengths (fibre segment included) are mm. ' +
    'Computed by llull, not approved; review required. Next: compare with a test coupon, springback_compensation for the tool values, or refine the mesh.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    analysisId: analysisIdSchema,
    formStep: z
      .string()
      .describe(
        'Id of the form step (affected[0] of add_analysis_step), e.g. the last rotation step of the bend. Its stored last increment is the formed state.',
      ),
    releaseStep: z
      .string()
      .describe(
        'Id of the release step: a later load-control step (the rotation / punch drive is dropped, the case constraints and any pair left active hold the strip; the contact pairs of the driven part must be inactive in it, see add_contact_pair activeSteps). Its last increment is the released state.',
      ),
    fibre: z
      .object({
        from: vec3('Start [x, y, z] of the undeformed fibre segment, document units.'),
        to: vec3('End [x, y, z] of the segment, document units; different from `from`.'),
        tolerance: z
          .number()
          .describe(
            'Mesh nodes within this distance of the segment are the fibre, document units, > 0 (for example 1e-6 of the length for a mid-surface line of nodes).',
          ),
      })
      .describe(
        'The bent fibre as a straight segment of the undeformed mesh, usually the mid-surface of the strip. At least 5 nodes must lie on it.',
      ),
    planeNormal: vec3(
      'Normal [x, y, z] of the bending plane (any non-zero length). Needed unless the form step is a rotation step (then its axis is used).',
    ).optional(),
    closedForm: z
      .object({
        thickness_mm: z.number().describe('Strip thickness T in millimetres, > 0.'),
        E: sourcedQuantity("Young's modulus")
          .optional()
          .describe('Young modulus with unit and source. Give E and yield together, or material.'),
        yield: sourcedQuantity('Yield strength').optional().describe('Yield strength with unit and source (the yield of the FE material).'),
        material: recordSchema
          .optional()
          .describe('Alternative to E and yield: read E and the named yield property from this material record.'),
        tangentModulus: tangentModulusSchema,
        nu: poissonSchema.optional(),
        stressState: stressStateSchema,
        airBend: z
          .object({
            punchToSupport_mm: z
              .number()
              .describe(
                'Distance in mm along the strip from the punch line (the symmetry plane under the punch) to the support (die contact apex), > 0.',
              ),
            fibreStartFromPunch_mm: z
              .number()
              .describe(
                'Distance in mm along the strip from the punch line to the FIRST fibre node, i.e. fibre.from, which must be the end nearer the punch line (0 when the fibre starts on the symmetry plane), >= 0; the whole fibre must lie within punchToSupport_mm.',
              ),
          })
          .optional()
          .describe(
            'Also evaluate the 3-point air-bend closed form (fibre-averaged): the loaded moment is linear from the punch line (M0) to zero at the support, M(x) = M0 (1 - x/a); each section follows the same moment-curvature law as the local form, the curvature is integrated along the fibre, M0 is calibrated so the closed-form loaded fibre has the fitted formed radius, then the moment is elastically removed and the released fibre is circle-fitted like the FE one. Returned as data.closedFormAirBend (the local closedForm is unchanged). Offsets run from fibre.from, so fibre.from MUST be the end nearer the punch line (a fibre given support -> punch mirrors the moment; this is not detected). A fibre tighter than the beam can bend under that moment (typically an elastic-perfectly plastic strip with a hinge at the punch line: give closedForm.tangentModulus) is NOT refused: regime "unreachable", tightestRadius, warning PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE, released values null, the FE fits and the local closedForm are still returned. A closed-form release below 5 % of the loaded curvature warns PRC_FE_SPRINGBACK_AIR_BEND_NEAR_ELASTIC (read curvatureDifference). Invalid geometry is the only refusal (PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID). Small-rotation statics.',
          ),
      })
      .optional()
      .describe('Also evaluate the pure-bending closed form (springback_calc) at the formed radius and compare.'),
  }),
  run: (doc, params, ctx?: ExecutionContext): CommandResult => {
    const invalid = (message: string, path: string): CommandResult =>
      refusePrc(doc, COMMAND, 'PRC_FE_SPRINGBACK_INPUT_INVALID', message, [params.analysisId], [path]);
    const found = nonlinearCase(doc, COMMAND, params.analysisId);
    if (isRefusal(found)) return found;
    const { analysis } = found;
    const nonlinear = analysis.nonlinear;
    const { formStep, releaseStep, fibre } = params;
    const problem =
      nonlinear === undefined ? { message: `analysis '${analysis.id}' has no steps`, path: 'formStep' } : inputProblem(nonlinear, params);
    if (nonlinear === undefined || problem !== null) return invalid(problem?.message ?? '', problem?.path ?? 'formStep');
    const [formAt, releaseAt] = [nonlinear.stepOrder.indexOf(formStep), nonlinear.stepOrder.indexOf(releaseStep)];
    const plane = normalOf(nonlinear, formStep, params.planeNormal);
    const request = params.closedForm;
    if (plane === null) return invalid('no plane normal', 'planeNormal');
    const material =
      request === undefined
        ? null
        : resolveMaterial(
            doc,
            ctx,
            {
              E: request.E,
              yield: request.yield,
              nu: request.nu,
              tangentModulus: request.tangentModulus,
              ...(request.material === undefined ? {} : { record: request.material }),
            },
            request.stressState,
          );
    if (material !== null && isMaterialFailure(material))
      return refusePrc(
        doc,
        COMMAND,
        material.code,
        material.message,
        [analysis.id],
        [`closedForm.${material.path.replace(/^material\./, '')}`],
      );

    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    const [mesh, results] = [trust.meshArtifact, trust.resultsArtifact];
    if (trust.state !== 'solved' || mesh === null || results === null)
      return refusePrc(
        doc,
        COMMAND,
        'PRC_RESULTS_MISSING',
        `analysis '${analysis.id}' is ${trust.state}${trust.problem === null ? '' : `: ${trust.problem.message}`}`,
        [analysis.id],
      );
    const [formSet, releaseSet] = [stepOfLoadCase(results, formAt), stepOfLoadCase(results, releaseAt)];
    if (formSet === undefined || releaseSet === undefined)
      return refusePrc(
        doc,
        COMMAND,
        'PRC_RESULTS_MISSING',
        `step '${formSet === undefined ? formStep : releaseStep}' has no stored increment: set outputIncrements to all or last_per_step`,
        [analysis.id],
      );

    const lengthToAnalysis = toMetres(doc, 1) / analysisLengthMetres(analysis.unitSystem);
    const mm = analysisLengthMetres(analysis.unitSystem) * 1000;
    const scaled = (point: Vec3): Vec3 => [point[0] * lengthToAnalysis, point[1] * lengthToAnalysis, point[2] * lengthToAnalysis];
    const nodes = fibreNodes(mesh, scaled(fibre.from), scaled(fibre.to), fibre.tolerance * lengthToAnalysis);
    if (nodes.nodes.length < MIN_FIBRE_NODES)
      return invalid(
        `the fibre selects ${nodes.nodes.length} mesh node(s), at least ${MIN_FIBRE_NODES} are needed: move the segment onto a line of nodes or raise the tolerance`,
        'fibre',
      );
    const contact = toolContact(analysis, nonlinear, formStep, releaseStep, fibreParts(mesh, nodes));
    if (contact.problem !== null) return invalid(contact.problem, 'releaseStep');
    const formed = fitDeformed(mesh, nodes, formSet, plane.normal);
    const released = fitDeformed(mesh, nodes, releaseSet, plane.normal);
    if (formed.fit === null || formed.fit === 'straight' || released.fit === null) {
      const which = formed.fit === null || formed.fit === 'straight' ? 'formed' : 'released';
      const missing = (which === 'formed' ? formed : released).missing;
      return refusePrc(
        doc,
        COMMAND,
        'PRC_FE_SPRINGBACK_FIT_FAILED',
        missing.length > 0
          ? `the ${which} state has no displacement at node(s) ${missing.slice(0, 5).join(', ')}`
          : `the ${which} fibre is straight or does not fit a circle`,
        [analysis.id],
      );
    }
    const thickness = request?.thickness_mm;
    const airBend =
      request?.airBend === undefined || material === null || thickness === undefined
        ? null
        : airBendFromFits(request.airBend, mesh, nodes, thickness, material, { formed: formed.fit, released: released.fit, mm });
    if (airBend?.refusal != null)
      return refusePrc(doc, COMMAND, airBend.refusal.code, airBend.refusal.message, [analysis.id], ['closedForm.airBend']);
    const built = springbackData({
      analysis,
      mm,
      mmPerDocumentUnit: toMetres(doc, 1) * 1000,
      formed: formed.fit,
      released: released.fit,
      request,
      material,
      steps: { formStep, releaseStep },
      fibre: { nodes: nodes.nodes.length, ...fibre },
      plane,
      contact,
      airBend,
    });
    return report(doc, `${COMMAND}: ${built.summary}`, built.data);
  },
});
