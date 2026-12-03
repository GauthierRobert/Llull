/**
 * Flexibility and stress intensification of a mitred bend (B31.3 up to 2018 App. D, Table D300 "mitre bend"; S5 / S6 for the formulas as
 * quoted, the code being paywalled). theta = half the deflection of one cut; T = wall, r2 = mean radius, s = spacing of adjacent cuts on the centreline.
 * Closely spaced (two or more cuts, s < r2 (1 + tan theta)): h = (cot theta / 2) (s T / r2^2), effective R1 = s cot theta / 2, valid for theta <= 22.5 degrees.
 * Single mitre or widely spaced: h = ((1 + cot theta) / 2) (T / r2), R1 = r2 (1 + cot theta) / 2.
 * Both: k = 1.52 / h^(5/6); ii = io = 0.9 / h^(2/3); each >= 1 (the same floor as a smooth bend).
 * @failure non-physical pipe, a cut that does not turn, closely spaced cuts with theta above 22.5 degrees -> MitreSifRefusal (the model refuses with PST_COMPONENT_UNSUPPORTED)
 */

import { pow } from '@lib/pow';
import type { SifValues } from './sif';

export interface MitreSifInput {
  readonly odMm: number;
  readonly wallMm: number;
  /** Total turn of the mitred bend, degrees. */
  readonly turnDeg: number;
  /** Cuts of the bend (1 = a single mitre). */
  readonly joints: number;
  /** Geometric centreline radius of the polygon of cuts (the effective radius the run was routed with), mm. */
  readonly radiusMm: number;
}

export interface MitreSifRefusal {
  readonly reason: string;
}

export interface MitreSifValues extends SifValues {
  readonly spacing: 'closely' | 'widely';
  /** theta, degrees. */
  readonly thetaDeg: number;
  /** Effective bend radius R1 of the code formula, mm. */
  readonly effectiveRadiusMm: number;
}

/** Largest theta of the closely spaced formulas, degrees. */
export const CLOSE_MITRE_MAX_THETA_DEG = 22.5;

const atLeastOne = (value: number): number => Math.max(1, value);

export function computeMitreSif(input: MitreSifInput): MitreSifValues | MitreSifRefusal {
  const { odMm, wallMm, turnDeg, joints, radiusMm } = input;
  const physical = odMm > 0 && wallMm > 0 && wallMm < odMm / 2;
  if (!physical) return { reason: `OD ${odMm} mm and wall ${wallMm} mm are not a physical pipe` };
  if (!(turnDeg > 0) || !(joints >= 1) || !(radiusMm > 0)) return { reason: 'the mitre has no turn, no cut or no radius' };
  const meanRadius = (odMm - wallMm) / 2;
  const thetaDeg = turnDeg / joints / 2;
  const tan = Math.tan((thetaDeg * Math.PI) / 180);
  const cot = 1 / tan;
  const spacing = 2 * radiusMm * tan;
  const closely = joints >= 2 && spacing < meanRadius * (1 + tan);
  if (closely && thetaDeg > CLOSE_MITRE_MAX_THETA_DEG + 1e-9)
    return {
      reason: `closely spaced mitre cuts with theta ${thetaDeg.toFixed(2)} degrees: the formulas are valid up to ${CLOSE_MITRE_MAX_THETA_DEG} degrees`,
    };
  const h = closely ? ((cot / 2) * (spacing * wallMm)) / (meanRadius * meanRadius) : ((1 + cot) / 2) * (wallMm / meanRadius);
  const effectiveRadiusMm = closely ? (spacing * cot) / 2 : (meanRadius * (1 + cot)) / 2;
  const k = atLeastOne(1.52 / pow(h, 5 / 6));
  const i = atLeastOne(0.9 / pow(h, 2 / 3));
  return {
    h,
    k,
    ii: i,
    io: i,
    ruleRow: closely ? 'SIF-MITRE-CLOSE' : 'SIF-MITRE-WIDE',
    grade: 'B',
    formula: closely
      ? 'h = (cot theta / 2) (s T / r2^2); k = 1.52 / h^(5/6); i = 0.9 / h^(2/3); each >= 1'
      : 'h = ((1 + cot theta) / 2) (T / r2); k = 1.52 / h^(5/6); i = 0.9 / h^(2/3); each >= 1',
    spacing: closely ? 'closely' : 'widely',
    thetaDeg,
    effectiveRadiusMm,
  };
}
