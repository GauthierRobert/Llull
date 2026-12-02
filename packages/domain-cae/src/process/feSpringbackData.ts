/** The data and summary of fe_springback_report from the two fits (pure assembly: rounding, closed-form record, items). */

import type { AnalysisCase } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import type { ArcFit } from './arcFit';
import type { BendMaterial } from './bendMaterial';
import { ARC_RESIDUAL_LIMIT, closedFormFor, type ClosedFormRow } from './feSpringback';
import { methodOf, provenanceOf, REVIEW_REASON, reviewReasonOf } from './springbackRows';
import type { AirBendOutcome } from './feSpringbackAirBend';
import type { ToolContact } from './feSpringbackContact';

const RAD_TO_DEG = 180 / Math.PI;

const round = (value: number): number => Number(value.toPrecision(12));
const roundOrNull = (value: number | null): number | null => (value === null ? null : round(value));

interface Item {
  readonly code: string;
  readonly severity: 'warning' | 'error';
  readonly message: string;
}

type Fit = ArcFit | 'straight';

const fitRow = (fit: Fit, mm: number, nodes: number): Record<string, unknown> =>
  fit === 'straight'
    ? { radius: null, centre: null, angleDeg: 0, residualRms: null, residualRelative: null, nodes }
    : {
        radius: round(fit.radius * mm),
        centre: fit.centre.map((value) => round(value * mm)),
        angleDeg: round(Math.abs(fit.angleRad) * RAD_TO_DEG),
        residualRms: round(fit.residualRms * mm),
        residualRelative: round(fit.residualRms / fit.radius),
        nodes: fit.points,
      };

/** The stress state a plane idealization corresponds to (plane_strain parts: plane_strain, plane_stress: uniaxial); null when no part is planar (a solid is not judged). */
function expectedState(analysis: AnalysisCase): BendMaterial['stressState'] | null {
  const kinds = Object.values(analysis.parts).map((part) => part.kind);
  if (kinds.includes('plane_strain')) return 'plane_strain';
  return kinds.includes('plane_stress') ? 'uniaxial' : null;
}

/** Warnings: small displacements, a fibre that is no circle, a straight released fibre, an elastic closed form, a stress state that does not match the parts. */
function fitItems(analysis: AnalysisCase, formed: ArcFit, released: Fit, closed: ClosedFormRow | null): Item[] {
  const items: Item[] = [];
  const warn = (code: string, message: string): number => items.push({ code, severity: 'warning', message });
  if (analysis.nonlinear?.nlgeom !== true)
    warn('PRC_FE_SPRINGBACK_NLGEOM_OFF', 'the case solves with small displacements: the fitted radii are not those of a large bend');
  for (const [name, fit] of [
    ['formed', formed],
    ['released', released],
  ] as const)
    if (fit !== 'straight' && fit.residualRms / fit.radius > ARC_RESIDUAL_LIMIT)
      warn(
        'PRC_FE_SPRINGBACK_FIT_RESIDUAL',
        `the ${name} fibre deviates from a circle by ${round((fit.residualRms / fit.radius) * 100)} % of its radius (limit ${ARC_RESIDUAL_LIMIT * 100} %)`,
      );
  if (released === 'straight')
    warn('PRC_FE_SPRINGBACK_RELEASED_STRAIGHT', 'the released fibre is straight: the bend sprang fully back (radius null, angle 0)');
  if (closed !== null && closed.regime === 'elastic')
    warn('PRC_BEND_ELASTIC', `u ${round(closed.u)} >= 0.5: the closed form does not yield (R >= ${round(closed.elasticLimitRadius)} mm)`);
  const expected = expectedState(analysis);
  if (closed !== null && expected !== null && closed.stressState !== expected)
    warn(
      'PRC_FE_SPRINGBACK_STATE_MISMATCH',
      `closedForm.stressState is ${closed.stressState} but the plane parts of the case call for ${expected} (plane_strain parts: plane_strain; plane_stress parts: uniaxial)`,
    );
  return items;
}

/** The `closedForm` record of the data: the closed-form row rounded, the inputs with their sources, the FE released radius against it. */
function closedFormRecord(closed: ClosedFormRow, material: BendMaterial, releasedRadius: number | null): Record<string, unknown> {
  const { effectiveTangent, ...elasticPlastic } = closed;
  return {
    ...elasticPlastic,
    ...(material.tangent === null ? {} : { effectiveTangent: round(effectiveTangent) }),
    u: round(closed.u),
    effectiveE: round(closed.effectiveE),
    effectiveYield: round(closed.effectiveYield),
    elasticLimitRadius: round(closed.elasticLimitRadius),
    closedFormRatio: roundOrNull(closed.closedFormRatio),
    releasedRadius: roundOrNull(closed.releasedRadius),
    releasedAngleDeg: roundOrNull(closed.releasedAngleDeg),
    radiusDifference: closed.releasedRadius === null || releasedRadius === null ? null : round(releasedRadius / closed.releasedRadius - 1),
    inputs: {
      E: material.E,
      yield: material.Y,
      ...(material.nu === null ? {} : { nu: material.nu }),
      ...(material.tangent === null ? {} : { tangentModulus: material.tangent }),
    },
    ...(material.tangent === null ? {} : { method: methodOf(material) }),
    formula: provenanceOf(material).formulas['closedForm'],
    note: 'moment-curvature closed form at the curvature of the fitted fibre (springback_calc takes the inside radius; R_i here is the fitted formed radius)',
  };
}

export interface DataInput {
  readonly analysis: AnalysisCase;
  /** Millimetres in one analysis length unit; `mmPerDocumentUnit` the same for the document unit. */
  readonly mm: number;
  readonly mmPerDocumentUnit: number;
  readonly formed: ArcFit;
  readonly released: Fit;
  readonly request: { readonly thickness_mm: number } | undefined;
  readonly material: BendMaterial | null;
  readonly steps: { readonly formStep: string; readonly releaseStep: string };
  readonly fibre: { readonly nodes: number; readonly from: Vec3; readonly to: Vec3; readonly tolerance: number };
  readonly plane: { readonly normal: Vec3; readonly source: string };
  readonly contact: ToolContact;
  /** The air-bend closed form (without a refusal), or null when not requested. */
  readonly airBend?: AirBendOutcome | null;
}

/**
 * The report data and the summary text.
 * @invariant lengths in mm (the fibre segment too), angles in degrees; a straight released fibre has radius null, angle 0 and the whole formed angle as springback
 */
export function springbackData(input: DataInput): { readonly data: Record<string, unknown>; readonly summary: string } {
  const { analysis, mm, material, request, fibre } = input;
  const { formed, released } = input;
  const formedRadius = formed.radius * mm;
  const formedAngleDeg = Math.abs(formed.angleRad) * RAD_TO_DEG;
  const releasedRadius = released === 'straight' ? null : released.radius * mm;
  const releasedAngleDeg = released === 'straight' ? 0 : Math.abs(released.angleRad) * RAD_TO_DEG;
  const closed =
    material === null || request === undefined ? null : closedFormFor(formedRadius, formedAngleDeg, request.thickness_mm, material);
  const items = fitItems(analysis, formed, released, closed);
  if (input.contact.kept.length > 0)
    items.push({
      code: 'PRC_FE_SPRINGBACK_CONTACT_KEPT',
      severity: 'warning',
      message: `contact pair(s) ${input.contact.kept.map((pair) => `'${pair.id}' (${pair.name})`).join(', ')} stay active in the release step: the released shape is supported by them, not free`,
    });
  if (input.airBend?.item != null) items.push(input.airBend.item);
  const closedForm = closed === null || material === null ? null : closedFormRecord(closed, material, releasedRadius);
  const [formedRow, releasedRow] = [fitRow(formed, mm, fibre.nodes), fitRow(released, mm, fibre.nodes)];
  const unverified = material?.unverified === true;
  const springbackDeg = round(formedAngleDeg - releasedAngleDeg);
  const toMm = (point: Vec3): Vec3 => [
    point[0] * input.mmPerDocumentUnit,
    point[1] * input.mmPerDocumentUnit,
    point[2] * input.mmPerDocumentUnit,
  ];
  const data = {
    analysisId: analysis.id,
    ...input.steps,
    lengthUnit: 'mm',
    angleUnit: 'deg',
    fibre: {
      nodes: fibre.nodes,
      from: toMm(fibre.from).map(round),
      to: toMm(fibre.to).map(round),
      tolerance: round(fibre.tolerance * input.mmPerDocumentUnit),
    },
    plane: input.plane,
    toolContact: { removed: input.contact.removed, kept: input.contact.kept },
    formed: formedRow,
    released: releasedRow,
    springbackDeg,
    radiusRatio: releasedRadius === null ? null : round(formedRadius / releasedRadius),
    closedForm,
    ...(input.airBend == null ? {} : { closedFormAirBend: input.airBend.record }),
    items,
    unverified,
    unverifiedReasons: material?.unverifiedReasons ?? [],
    reviewRequired: true,
    reviewReason: material === null ? REVIEW_REASON : reviewReasonOf(material),
  };
  const difference = closedForm?.['radiusDifference'];
  const closedText =
    closedForm === null || closedForm['releasedRadius'] === null
      ? ''
      : `; closed form R_f ${String(closedForm['releasedRadius'])} mm${typeof difference === 'number' ? ` (FE ${round(difference * 100)} %)` : ''}`;
  const airRadius = input.airBend?.record['releasedRadius'];
  const airDifference = input.airBend?.record['radiusDifference'];
  const airText =
    typeof airRadius === 'number'
      ? `; air-bend closed form R_f ${airRadius} mm${typeof airDifference === 'number' ? ` (FE ${round(airDifference * 100)} %)` : ''}`
      : '';
  const releasedText =
    releasedRow['radius'] === null ? 'straight' : `R ${String(releasedRow['radius'])} mm at ${String(releasedRow['angleDeg'])} deg`;
  return {
    data,
    summary: `'${analysis.id}' ${fibre.nodes} fibre nodes: formed R ${String(formedRow['radius'])} mm at ${String(formedRow['angleDeg'])} deg -> released ${releasedText} (springback ${springbackDeg} deg)${closedText}${airText}; ${input.contact.removed.length} tool contact pair(s) removed in the release; ${items.length} item(s).${unverified ? ' Unverified inputs.' : ''} Not approved: review required.`,
  };
}
