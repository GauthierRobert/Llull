/** Result rows of springback_calc / springback_compensation / check_process (PHY-16 §3 `SpringbackRow`), pure numbers in mm, MPa and degrees. */

import type { BendMaterial } from './bendMaterial';
import {
  effectiveProperties,
  effectiveTangent,
  elasticLimitRadius,
  formedAngle,
  formedRadius,
  gardinerRatio,
  loadingParameter,
  sensitivity,
  toolAngle,
  toolRadiusFor,
  type ToolRadiusFailure,
} from './springback';

export const METHOD = 'elastic_perfectly_plastic_pure_bending' as const;

export const METHOD_HARDENING = 'linear_isotropic_hardening_pure_bending' as const;

export const REVIEW_REASON =
  'Computed by llull, not approved: an elastic-perfectly plastic pure-bending estimate (no hardening, thinning or Bauschinger effect). A qualified person must review it before it drives tooling.';

const PROVENANCE = {
  formulas: {
    formedRadius:
      'k_i = 1/R_i, k_y = 2Y/(E T); M = (Y T^2/6) 1.5 (1 - (k_y/k_i)^2/3); dk = M/(E T^3/12); R_f = 1/(k_i - dk); elastic when k_i <= k_y',
    closedForm: 'R_i/R_f = 4u^3 - 3u + 1, u = R_i Y/(E T), u < 1/2',
    angle: 'theta_f (R_f + T/2) = theta_i (R_i + T/2)',
    planeStrain: "E' = E/(1 - nu^2), Y' = 2Y/sqrt(3)",
    sensitivity: 'kappa = |d ln R_f / d ln Y| = 3u(2u+1)/((u+1)(1-2u)) at fixed R_i (from R_f = R_i/((1-2u)^2 (1+u)))',
    compensation: 'bisection of R_i -> R_f(R_i) on (1e-6 T, R_f target), 300 iterations; theta_i = theta_f (R_f + T/2)/(R_i + T/2)',
  },
  sources: [
    'docs/physics/16-process-physics/validation/generate_prc_reference.py (moment-curvature derivation, both forms agree)',
    'validation/sources.md S3: Gardiner, Trans. ASME 79 (1957), citation only (original not fetched)',
  ],
} as const;

const REVIEW_REASON_HARDENING =
  'Computed by llull, not approved: a linear-isotropic-hardening pure-bending estimate (no thinning or Bauschinger effect, tangent modulus as given). A qualified person must review it before it drives tooling.';

const HARDENING_FORMULAS = {
  formedRadius:
    "r = E_t'/E'; k_i = 1/R_i, k_y = 2Y/(E T); M = (1 - r) (Y T^2/4)(1 - (k_y/k_i)^2/3) + E_t' k_i T^3/12; dk = M/(E T^3/12); R_f = 1/(k_i - dk); elastic when k_i <= k_y",
  closedForm: "R_i/R_f = (1 - r)(4u^3 - 3u + 1), u = R_i Y/(E T), u < 1/2, r = E_t'/E'",
  hardening:
    "sigma = Y + E_t (eps - Y/E) beyond yield, isotropic (no reverse yield); plane strain: H = E E_t/(E - E_t), H' = 4H/3, E_t' = E' H'/(E' + H')",
  sensitivity: 'unchanged by hardening at fixed E_t (R_f = R_i/((1 - r)(4u^3 - 3u + 1)): the factor 1 - r does not depend on Y)',
} as const;

/** Method id of a bend: the elastic-perfectly plastic one, or the linear hardening one when a tangent modulus was given. */
export const methodOf = (material: BendMaterial): typeof METHOD | typeof METHOD_HARDENING =>
  material.tangent === null ? METHOD : METHOD_HARDENING;

export const reviewReasonOf = (material: BendMaterial): string => (material.tangent === null ? REVIEW_REASON : REVIEW_REASON_HARDENING);

/** PROVENANCE, with the hardening formulas in place of the elastic-perfectly plastic ones when a tangent modulus was given. */
export function provenanceOf(material: BendMaterial | null): {
  readonly formulas: Readonly<Record<string, string>>;
  readonly sources: readonly string[];
} {
  if (material === null || material.tangent === null) return PROVENANCE;
  return {
    ...PROVENANCE,
    formulas: { ...PROVENANCE.formulas, ...HARDENING_FORMULAS },
    sources: [
      ...PROVENANCE.sources,
      'docs/physics/16-process-physics/TECHNICAL_SPEC.md §13.7 (derivation of the hardening moment-curvature closed form)',
    ],
  };
}

/** Rounded to 12 significant digits like the reference files (display, not arithmetic). */
const round12 = (value: number): number => (value === 0 || !Number.isFinite(value) ? value : Number(value.toPrecision(12)));

export interface Geometry {
  readonly thickness: number;
  readonly insideRadius: number;
  readonly angleDeg: number;
}

export interface SpringbackRow {
  readonly bendId?: string;
  readonly thickness: number;
  readonly insideRadius: number;
  readonly angleDeg: number;
  readonly u: number;
  readonly regime: 'plastic' | 'elastic';
  readonly formedRadius: number | null;
  readonly formedAngleDeg: number | null;
  readonly springbackDeg: number | null;
  readonly closedFormRatio: number | null;
  readonly elasticLimitRadius: number;
}

export interface CompensationRow {
  readonly bendId?: string;
  readonly thickness: number;
  readonly targetRadius: number;
  readonly targetAngleDeg: number;
  readonly toolRadius: number | null;
  readonly toolAngleDeg: number | null;
  readonly overbendDeg: number | null;
  readonly regime: 'plastic' | 'unreachable';
  /** Why a target has no tool values (regime unreachable). */
  readonly reason?: ToolRadiusFailure;
  /** kappa = |d ln R_f / d ln Y| at the solved tool u (a 1 % error of Y changes the formed radius by kappa %); null when unreachable. */
  readonly sensitivity: number | null;
  readonly u: number | null;
  readonly formedRadius: number | null;
  readonly formedAngleDeg: number | null;
}

/** The first geometry problem (T or R <= 0, angle outside (0, 180], non-finite), or null. */
export function geometryProblem(geometry: Geometry): { readonly message: string; readonly path: string } | null {
  const { thickness, insideRadius, angleDeg } = geometry;
  if (!Number.isFinite(thickness) || thickness <= 0) return { message: `thickness ${thickness} mm must be positive`, path: 'thickness_mm' };
  if (!Number.isFinite(insideRadius) || insideRadius <= 0)
    return { message: `inside radius ${insideRadius} mm must be positive`, path: 'insideRadius_mm' };
  if (!Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg > 180)
    return { message: `bend angle ${angleDeg} deg must be in (0, 180]`, path: 'angle_deg' };
  return null;
}

/** E', Y' and E_t' (0 without a tangent modulus) of the bend in its stress state. */
function effective(material: BendMaterial): { readonly E: number; readonly Y: number; readonly Et: number } {
  const nu = material.nu === null ? null : material.nu.value;
  const { E, Y } = effectiveProperties(material.E.value, material.Y.value, nu, material.stressState);
  const tangent = material.tangent === null ? 0 : effectiveTangent(material.E.value, material.tangent.value, nu, material.stressState);
  return { E, Y, Et: tangent };
}

/** Forward springback of a bend formed with inside radius R_i to angle theta_i (the tool values). */
export function springbackRow(geometry: Geometry, material: BendMaterial, bendId?: string): SpringbackRow {
  const { E, Y, Et } = effective(material);
  const { thickness: T, insideRadius: Ri, angleDeg } = geometry;
  const u = loadingParameter(Ri, T, E, Y);
  const Rf = formedRadius(Ri, T, E, Y, Et);
  const elastic = !Number.isFinite(Rf);
  const thetaF = elastic ? null : formedAngle(angleDeg, Ri, Rf, T);
  return {
    ...(bendId === undefined ? {} : { bendId }),
    thickness: T,
    insideRadius: Ri,
    angleDeg,
    u: round12(u),
    regime: elastic ? 'elastic' : 'plastic',
    formedRadius: elastic ? null : round12(Rf),
    formedAngleDeg: thetaF === null ? null : round12(thetaF),
    springbackDeg: thetaF === null ? null : round12(angleDeg - thetaF),
    closedFormRatio: elastic ? null : round12(gardinerRatio(u, Et / E)),
    elasticLimitRadius: round12(elasticLimitRadius(E, T, Y)),
  };
}

/** Tool radius and angle that give the target formed radius and angle. */
export function compensationRow(
  target: { readonly formedRadius: number; readonly formedAngleDeg: number },
  thickness: number,
  material: BendMaterial,
  bendId?: string,
): CompensationRow {
  const { E, Y, Et } = effective(material);
  const Ri = toolRadiusFor(target.formedRadius, thickness, E, Y, Et);
  const base = {
    ...(bendId === undefined ? {} : { bendId }),
    thickness,
    targetRadius: target.formedRadius,
    targetAngleDeg: target.formedAngleDeg,
  };
  if (typeof Ri === 'string')
    return {
      ...base,
      toolRadius: null,
      toolAngleDeg: null,
      overbendDeg: null,
      regime: 'unreachable',
      reason: Ri,
      sensitivity: null,
      u: null,
      formedRadius: null,
      formedAngleDeg: null,
    };
  const Rf = formedRadius(Ri, thickness, E, Y, Et);
  const thetaI = toolAngle(target.formedAngleDeg, Ri, Rf, thickness);
  return {
    ...base,
    toolRadius: round12(Ri),
    toolAngleDeg: round12(thetaI),
    overbendDeg: round12(thetaI - target.formedAngleDeg),
    regime: 'plastic',
    sensitivity: round12(sensitivity(loadingParameter(Ri, thickness, E, Y))),
    u: round12(loadingParameter(Ri, thickness, E, Y)),
    formedRadius: round12(Rf),
    formedAngleDeg: round12(formedAngle(thetaI, Ri, Rf, thickness)),
  };
}
