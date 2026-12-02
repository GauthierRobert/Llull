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
import { isRefusal, nonlinearCase } from '../nonlinear/settings';
import { stepOfLoadCase } from '../results/fields';
import {
  type BendMaterial,
  isMaterialFailure,
  poissonSchema,
  recordSchema,
  resolveMaterial,
  sourcedQuantity,
  stressStateSchema,
} from './bendMaterial';
import { refusePrc } from './codes';
import type { ArcFit } from './arcFit';
import { ARC_RESIDUAL_LIMIT, closedFormFor, type ClosedFormRow, fibreNodes, fitDeformed, MIN_FIBRE_NODES } from './feSpringback';
import { PROVENANCE, REVIEW_REASON } from './springbackRows';

const COMMAND = 'fe_springback_report';
const RAD_TO_DEG = 180 / Math.PI;

const round = (value: number): number => Number(value.toPrecision(12));
const roundOrNull = (value: number | null): number | null => (value === null ? null : round(value));

interface Item {
  readonly code: string;
  readonly severity: 'warning' | 'error';
  readonly message: string;
}

const fitRow = (fit: ArcFit, mm: number): Record<string, unknown> => ({
  radius: round(fit.radius * mm),
  centre: fit.centre.map((value) => round(value * mm)),
  angleDeg: round(Math.abs(fit.angleRad) * RAD_TO_DEG),
  residualRms: round(fit.residualRms * mm),
  residualRelative: round(fit.residualRms / fit.radius),
  nodes: fit.points,
});

/** Warnings of the fits: small-displacement case, a fibre that is no circle (formed / released), an elastic closed form. */
function fitItems(nlgeom: boolean, formed: ArcFit, released: ArcFit, closed: ClosedFormRow | null): Item[] {
  const items: Item[] = [];
  if (!nlgeom)
    items.push({
      code: 'PRC_FE_SPRINGBACK_NLGEOM_OFF',
      severity: 'warning',
      message: 'the case solves with small displacements: the fitted radii are not those of a large bend',
    });
  for (const [name, fit] of [
    ['formed', formed],
    ['released', released],
  ] as const)
    if (fit.residualRms / fit.radius > ARC_RESIDUAL_LIMIT)
      items.push({
        code: 'PRC_FE_SPRINGBACK_FIT_RESIDUAL',
        severity: 'warning',
        message: `the ${name} fibre deviates from a circle by ${round((fit.residualRms / fit.radius) * 100)} % of its radius (limit ${ARC_RESIDUAL_LIMIT * 100} %)`,
      });
  if (closed !== null && closed.regime === 'elastic')
    items.push({
      code: 'PRC_BEND_ELASTIC',
      severity: 'warning',
      message: `u ${round(closed.u)} >= 0.5: the closed form does not yield (R >= ${round(closed.elasticLimitRadius)} mm)`,
    });
  return items;
}

/** The `closedForm` record of the data: the closed-form row rounded, the inputs with their sources, the FE released radius against it. */
function closedFormRecord(
  closed: ClosedFormRow,
  material: BendMaterial,
  releasedRadius: number,
): Record<string, unknown> & { readonly releasedRadius: number | null; readonly radiusDifference: number | null } {
  return {
    ...closed,
    u: round(closed.u),
    effectiveE: round(closed.effectiveE),
    effectiveYield: round(closed.effectiveYield),
    elasticLimitRadius: round(closed.elasticLimitRadius),
    closedFormRatio: roundOrNull(closed.closedFormRatio),
    releasedRadius: roundOrNull(closed.releasedRadius),
    releasedAngleDeg: roundOrNull(closed.releasedAngleDeg),
    radiusDifference: closed.releasedRadius === null ? null : round(releasedRadius / closed.releasedRadius - 1),
    inputs: { E: material.E, yield: material.Y, ...(material.nu === null ? {} : { nu: material.nu }) },
    formula: PROVENANCE.formulas.closedForm,
  };
}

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
  if (nonlinear.steps[releaseStep]?.control.kind === 'rotation')
    return { message: `releaseStep '${releaseStep}' still prescribes a rotation: it is a drive, not a release`, path: 'releaseStep' };
  const span = Math.hypot(fibre.to[0] - fibre.from[0], fibre.to[1] - fibre.from[1], fibre.to[2] - fibre.from[2]);
  if (![...fibre.from, ...fibre.to, fibre.tolerance].every(Number.isFinite) || !(span > 0) || !(fibre.tolerance > 0))
    return { message: 'fibre needs finite from != to and a tolerance > 0', path: 'fibre' };
  const plane = normalOf(nonlinear, formStep, params.planeNormal);
  if (plane === null || !(Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) > 0) || !plane.normal.every(Number.isFinite))
    return {
      message: `give planeNormal (non-zero): step '${formStep}' is not a rotation step, so it has no axis to take`,
      path: 'planeNormal',
    };
  const thickness = params.closedForm?.thickness_mm;
  if (thickness !== undefined && !(Number.isFinite(thickness) && thickness > 0))
    return { message: `thickness_mm ${thickness} must be positive`, path: 'closedForm.thickness_mm' };
  return null;
}

/**
 * @affects none; data = { analysisId, formStep, releaseStep, lengthUnit 'mm', angleUnit 'deg', fibre { nodes, from, to, tolerance } (document units), plane { normal, source }, formed { radius, centre,
 *   angleDeg, residualRms, residualRelative, nodes }, released { ... }, springbackDeg = formed.angleDeg - released.angleDeg, radiusRatio = formed.radius / released.radius, closedForm | null, items[],
 *   unverified, unverifiedReasons[], reviewRequired, reviewReason, provenance }
 * @invariant read-only; every number comes from the stored results that verify against their artifact (state solved) and is never recomputed from the document; the fibre is a straight segment in the
 *   undeformed mesh, the circle is least-squares on the geometric residual (3 or more nodes, here at least 5); closedForm takes the formed fitted radius as R_i
 * @failure unknown case -> FEA_ANALYSIS_NOT_FOUND; other type -> NLS_CASE_NOT_NONLINEAR; unknown / misordered steps, bad fibre, no plane normal, bad thickness -> PRC_FE_SPRINGBACK_INPUT_INVALID;
 *   material inputs -> PRC_MATERIAL_INPUT_MISSING / PRC_UNIT_INVALID / PRC_POISSON_MISSING; unsolved case or step without stored increment -> PRC_RESULTS_MISSING; straight or non-finite fibre ->
 *   PRC_FE_SPRINGBACK_FIT_FAILED (refusals, unchanged doc)
 */
export const feSpringbackReport = defineCommand({
  name: 'fe_springback_report',
  description:
    'Reads the springback of a bent strip from a SOLVED nonlinear_static case with a form step (for example add_analysis_step control.kind "rotation" of one end of a clamped plane-strain strip) and a ' +
    'later release step (the drive removed: a step of another control kind, so the end is free). The fibre is a straight segment { from, to, tolerance } of the UNDEFORMED mesh (document units; use the ' +
    'mid-surface of the strip): the mesh nodes within tolerance of it, ordered along it (at least 5). At the end of formStep and of releaseStep their deformed positions (mesh + stored displacement) are fitted ' +
    'by a least-squares circle in the plane normal to planeNormal (default: the rotation axis of the form step). Returns data { formed, released: { radius (mm), centre, angleDeg (angle the fibre turns ' +
    'through about the centre: for a fibre clamped at one end this is the end rotation), residualRms, residualRelative, nodes }, springbackDeg = formed.angleDeg - released.angleDeg, radiusRatio = ' +
    'formed.radius / released.radius, items[] (PRC_* codes) }. closedForm { thickness_mm, E + yield (value, unit, source) or a material record, nu, stressState } adds the elastic-perfectly plastic ' +
    'pure-bending closed form of springback_calc evaluated at the fitted formed radius (R_i = formed.radius of the fibre, so give the mid-surface fibre): releasedRadius, releasedAngleDeg and the relative ' +
    'difference of the FE released radius (plane strain uses E/(1 - nu^2) and 2Y/sqrt(3); the FE yield is the 3D yield). The release must have no stored increment missing (outputIncrements all or last_per_step). ' +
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
        'Id of the release step: a later step that is not a rotation control (the rotation is released, the case constraints hold alone). Its last increment is the released state.',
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
        nu: poissonSchema.optional(),
        stressState: stressStateSchema,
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
            { E: request.E, yield: request.yield, nu: request.nu, ...(request.material === undefined ? {} : { record: request.material }) },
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
    const formed = fitDeformed(mesh, nodes, formSet, plane.normal);
    const released = fitDeformed(mesh, nodes, releaseSet, plane.normal);
    if (formed.fit === null || released.fit === null) {
      const which = formed.fit === null ? 'formed' : 'released';
      const missing = (formed.fit === null ? formed : released).missing;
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
    const [formedRow, releasedRow] = [fitRow(formed.fit, mm), fitRow(released.fit, mm)];
    const formedRadius = formed.fit.radius * mm;
    const formedAngleDeg = Math.abs(formed.fit.angleRad) * RAD_TO_DEG;
    const closed =
      material === null || request === undefined ? null : closedFormFor(formedRadius, formedAngleDeg, request.thickness_mm, material);
    const items = fitItems(nonlinear.nlgeom === true, formed.fit, released.fit, closed);
    const releasedRadius = released.fit.radius * mm;
    const closedForm = closed === null || material === null ? null : closedFormRecord(closed, material, releasedRadius);
    const springbackDeg = formedAngleDeg - Math.abs(released.fit.angleRad) * RAD_TO_DEG;
    const unverified = material?.unverified === true;
    const data = {
      analysisId: analysis.id,
      formStep,
      releaseStep,
      lengthUnit: 'mm',
      angleUnit: 'deg',
      fibre: { nodes: nodes.nodes.length, from: fibre.from, to: fibre.to, tolerance: fibre.tolerance },
      plane: { normal: plane.normal, source: plane.source },
      formed: formedRow,
      released: releasedRow,
      springbackDeg: round(springbackDeg),
      radiusRatio: round(formedRadius / releasedRadius),
      closedForm,
      items,
      unverified,
      unverifiedReasons: material?.unverifiedReasons ?? [],
      reviewRequired: true,
      reviewReason: REVIEW_REASON,
    };
    const closedText =
      closedForm === null || closedForm.releasedRadius === null
        ? ''
        : `; closed form R_f ${closedForm.releasedRadius} mm (FE ${closedForm.radiusDifference === null ? '' : `${round(closedForm.radiusDifference * 100)} %`})`;
    return report(
      doc,
      `${COMMAND}: '${analysis.id}' ${nodes.nodes.length} fibre nodes: formed R ${formedRow['radius']} mm at ${formedRow['angleDeg']} deg -> released R ${releasedRow['radius']} mm at ${releasedRow['angleDeg']} deg (springback ${data.springbackDeg} deg)${closedText}; ${items.length} item(s).${unverified ? ' Unverified inputs.' : ''} Not approved: review required.`,
      data,
    );
  },
});
