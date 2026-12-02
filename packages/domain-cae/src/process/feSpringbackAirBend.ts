/** The air-bend (fibre-averaged) closed form of fe_springback_report: the record of the data, its items and its refusals (pure assembly over airBend.ts). */

import type { AirBendSolution } from './airBend';
import { solveAirBend } from './airBend';
import { maxOf } from '@lib/arrayExtrema';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { ArcFit } from './arcFit';
import type { BendMaterial } from './bendMaterial';
import { closedFormFor, type ClosedFormRow, type Fibre } from './feSpringback';
import { nodeCoordinates } from '../results/fields';

const RAD_TO_DEG = 180 / Math.PI;
/**
 * Released-to-loaded curvature ratio (closed form) below which the released fibre is nearly straight and the radius difference is dominated by a tiny curvature
 * (a named llull choice, not a material value): R_loaded / R_released < 5 %.
 */
const NEAR_ELASTIC_CURVATURE_RATIO = 0.05;

const round = (value: number): number => Number(value.toPrecision(12));

export interface AirBendRequest {
  readonly punchToSupport_mm: number;
  readonly fibreStartFromPunch_mm: number;
}

export interface AirBendOutcome {
  readonly record: Record<string, unknown>;
  readonly item: { readonly code: string; readonly severity: 'warning'; readonly message: string } | null;
  readonly refusal: { readonly code: 'PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID'; readonly message: string } | null;
}

/** The first problem of the geometry of a request against the fibre length (mm), or null. */
function airBendProblem(request: AirBendRequest, offsets: readonly number[]): string | null {
  const { punchToSupport_mm: span, fibreStartFromPunch_mm: start } = request;
  if (!(Number.isFinite(span) && span > 0)) return `punchToSupport_mm ${span} must be positive`;
  if (!(Number.isFinite(start) && start >= 0)) return `fibreStartFromPunch_mm ${start} must be >= 0`;
  const end = maxOf(offsets);
  return end <= span ? null : `the fibre ends ${round(end)} mm from the punch line, beyond the support at ${span} mm`;
}

const outcome = (
  record: Record<string, unknown>,
  refusal: AirBendOutcome['refusal'] = null,
  item: AirBendOutcome['item'] = null,
): AirBendOutcome => ({ record, item, refusal });

/**
 * The air-bend closed form at the formed fitted radius `formedRadius` (mm), formed angle `formedAngleDeg`, and the FE released radius / angle (mm, deg; null when straight).
 * @invariant `offsets` = distance of every fibre node from the punch line (mm); peak curvature calibrated so the closed-form loaded fibre has the FE fitted formed radius
 * @failure formed radius tighter than the beam can reach -> regime 'unreachable' + warning PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE (EPP: no hardening to place the curvature; hardening: punch-line radius below T/2); above first yield -> elastic item, released null; closed form nearly straight -> NEAR_ELASTIC item; invalid geometry or a failed fit -> the only refusal, INPUT_INVALID
 */
function airBendComparison(
  request: AirBendRequest,
  offsets: readonly number[],
  thickness: number,
  row: ClosedFormRow,
  formed: { readonly radius: number; readonly angleDeg: number },
  released: { readonly radius: number | null; readonly angleDeg: number },
): AirBendOutcome {
  const problem = airBendProblem(request, offsets);
  const base = {
    model: 'three_point_air_bend_fibre_averaged',
    punchToSupport_mm: request.punchToSupport_mm,
    fibreStartFromPunch_mm: request.fibreStartFromPunch_mm,
  };
  if (problem !== null)
    return outcome({ ...base, releasedRadius: null }, { code: 'PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID', message: problem });
  const solution: AirBendSolution = solveAirBend(
    {
      thickness,
      E: row.effectiveE,
      Y: row.effectiveYield,
      tangent: row.effectiveTangent,
      punchToSupport: request.punchToSupport_mm,
      offsets,
    },
    formed.radius,
  );
  if (solution.kind === 'fit_failed')
    return outcome(
      { ...base, releasedRadius: null },
      {
        code: 'PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID',
        message: 'the closed-form fibre could not be fitted (fewer than 3 nodes or a degenerate section)',
      },
    );
  if (solution.kind === 'unreachable') {
    const reason =
      row.effectiveTangent === 0
        ? 'an elastic-perfectly plastic beam under a point load cannot concentrate curvature (the moment tends to the plastic moment, k = k_y / sqrt(3 - 2 M / M_y)): give closedForm.tangentModulus (a measured hardening) or use the local closedForm'
        : `the punch-line radius would have to be below T/2 = ${round(thickness / 2)} mm, where beam theory is not valid`;
    return outcome(
      { ...base, regime: 'unreachable', tightestRadius: round(solution.tightestRadius), releasedRadius: null, radiusDifference: null },
      null,
      {
        code: 'PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE',
        severity: 'warning',
        message: `the formed fibre radius ${round(formed.radius)} mm is below ${round(solution.tightestRadius)} mm, the tightest this fibre can take under the linear 3-point moment: ${reason}`,
      },
    );
  }
  if (solution.kind === 'elastic')
    return outcome({ ...base, regime: 'elastic', releasedRadius: null, releasedAngleDeg: null, radiusDifference: null }, null, {
      code: 'PRC_FE_SPRINGBACK_AIR_BEND_ELASTIC',
      severity: 'warning',
      message: `formed radius ${round(formed.radius)} mm is above the first-yield radius of the beam: nothing to release in the air-bend closed form`,
    });
  const closed = solution.released === 'straight' ? null : solution.released;
  const releasedRadius = closed === null ? null : closed.radius;
  const releasedAngleDeg = closed === null ? 0 : closed.angleRad * RAD_TO_DEG;
  const closedCurvature = releasedRadius === null ? 0 : 1 / releasedRadius;
  const nearElastic = releasedRadius === null || formed.radius / releasedRadius < NEAR_ELASTIC_CURVATURE_RATIO;
  return outcome(
    {
      ...base,
      regime: 'plastic',
      peakCurvature: round(solution.peakCurvature),
      peakMoment: round(solution.peakMoment),
      plasticMomentFraction: round(solution.peakMoment / (row.effectiveYield * thickness * thickness * 0.25)),
      loadedRadius: round(solution.loaded.radius),
      loadedAngleDeg: round(solution.loaded.angleRad * RAD_TO_DEG),
      releasedRadius: releasedRadius === null ? null : round(releasedRadius),
      releasedAngleDeg: round(releasedAngleDeg),
      closedFormRatio: releasedRadius === null ? null : round(formed.radius / releasedRadius),
      springbackDeg: round(solution.loaded.angleRad * RAD_TO_DEG - releasedAngleDeg),
      radiusDifference: releasedRadius === null || released.radius === null ? null : round(released.radius / releasedRadius - 1),
      curvatureDifference: round((released.radius === null ? 0 : 1 / released.radius) - closedCurvature),
      angleDifferenceDeg: round(released.angleDeg - releasedAngleDeg),
      note: 'moment-curvature law integrated along the fibre under the linear 3-point moment M(x) = M0 (1 - x/a) (small-rotation statics); peak curvature calibrated to the fitted formed radius of the fibre; moment per unit width in N, curvature in 1/mm (curvatureDifference = FE released - closed form)',
    },
    null,
    nearElastic
      ? {
          code: 'PRC_FE_SPRINGBACK_AIR_BEND_NEAR_ELASTIC',
          severity: 'warning',
          message:
            releasedRadius === null
              ? 'the closed-form release is straight (no section of the fibre is plastic): released radius null, read curvatureDifference'
              : `the closed-form released curvature is ${round((formed.radius / releasedRadius) * 100)} % of the loaded one (below ${NEAR_ELASTIC_CURVATURE_RATIO * 100} %): the fibre is nearly straight after release and radiusDifference is not meaningful, read curvatureDifference`,
        }
      : null,
  );
}

/** Distance of every fibre node from the punch line (mm): `start` plus the undeformed distance from the first fibre node (mesh units times `mm`). */
function fibreOffsets(mesh: FeMeshArtifact, fibre: Fibre, start: number, mm: number): number[] {
  const coordinates = nodeCoordinates(mesh);
  const firstNode = fibre.nodes[0];
  const first = firstNode === undefined ? undefined : coordinates.get(firstNode);
  return fibre.nodes.map((node) => {
    const at = coordinates.get(node);
    return first === undefined || at === undefined
      ? Number.NaN
      : start + Math.hypot(at[0] - first[0], at[1] - first[1], at[2] - first[2]) * mm;
  });
}

/** The comparison from the two fits (analysis units, `mm` per unit): the closed-form row is recomputed at the fitted formed radius exactly as the local form does. */
export function airBendFromFits(
  request: AirBendRequest,
  mesh: FeMeshArtifact,
  fibre: Fibre,
  thickness: number,
  material: BendMaterial,
  fits: { readonly formed: ArcFit; readonly released: ArcFit | 'straight'; readonly mm: number },
): AirBendOutcome {
  const { formed, released, mm } = fits;
  const formedState = { radius: formed.radius * mm, angleDeg: Math.abs(formed.angleRad) * RAD_TO_DEG };
  const releasedState =
    released === 'straight'
      ? { radius: null, angleDeg: 0 }
      : { radius: released.radius * mm, angleDeg: Math.abs(released.angleRad) * RAD_TO_DEG };
  const row = closedFormFor(formedState.radius, formedState.angleDeg, thickness, material);
  return airBendComparison(
    request,
    fibreOffsets(mesh, fibre, request.fibreStartFromPunch_mm, mm),
    thickness,
    row,
    formedState,
    releasedState,
  );
}
