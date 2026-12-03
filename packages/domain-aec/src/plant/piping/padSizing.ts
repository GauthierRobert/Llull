/**
 * Reinforcing pad of a welded branch connection by area replacement (ASME B31.3 section 304.3.3, branch at 90 degrees; equations as transcribed here, to be verified against the
 * edition in force: the command reports them as a preliminary design for a reviewer, never as approval).
 *
 *   t_h, t_b = P D / (2 (S E W + P Y))            required thickness of header / branch (pressure design, 304.1.2)
 *   T_h, T_b = nominal wall x (1 - mill tolerance) minimum thickness of header / branch
 *   d1 = D_b - 2 (T_b - c)                         length removed from the run at the opening
 *   A1 = t_h d1                                    area required (2 - sin 90)
 *   d2 = max(d1, (T_b - c) + (T_h - c) + d1 / 2), at most D_h        half-width of the reinforcement zone
 *   A2 = (2 d2 - d1)(T_h - t_h - c)                excess area in the header wall
 *   L4 = min(2.5 (T_h - c), 2.5 (T_b - c) + T_r)   height of the zone above the header
 *   A3 = 2 L4 (T_b - t_b - c) x min(1, S_b / S_h)  excess area in the branch wall, reduced by the stress ratio when the branch allowable is lower (304.3.3)
 *   A4 = (D_p - D_b) T_r x min(1, S_p / S_h)       area of the pad of outside diameter D_p and thickness T_r, reduced the same way
 *   pad needed when A2 + A3 < A1: D_p = D_b + (A1 - A2 - A3) / (T_r min(1, S_p / S_h)), at most 2 d2 (a wider pad is outside the zone: thicken it)
 *   t_b uses the branch allowable S_b. A wall with t >= D / 6 is flagged (304.1.2(b): the equation needs special consideration there).
 * An excess below zero counts as zero. Pure; lengths in mm, stresses and pressure in MPa.
 */

export interface PadInput {
  readonly headerOdMm: number;
  readonly headerWallMm: number;
  readonly branchOdMm: number;
  readonly branchWallMm: number;
  readonly pressureMPa: number;
  readonly allowableStressMPa: number;
  /** Allowable stress of the branch pipe and of the pad material; absent = the header's (reported as an assumption by the command). */
  readonly branchAllowableStressMPa?: number | undefined;
  readonly padAllowableStressMPa?: number | undefined;
  /** Quality factor E and weld joint strength reduction factor W. */
  readonly jointEfficiency: number;
  readonly weldStrengthReduction: number;
  /** Coefficient Y of Table 304.1.1. */
  readonly y: number;
  /** Corrosion plus mechanical allowance c. */
  readonly allowanceMm: number;
  /** Mill undertolerance as a fraction of the nominal wall (0.125 for seamless pipe to ASME B36.10). */
  readonly millTolerance: number;
  /** Pad thickness T_r; absent = the minimum header wall T_h. */
  readonly padThicknessMm?: number | undefined;
}

export interface PadDesign {
  readonly requiredHeaderMm: number;
  readonly requiredBranchMm: number;
  readonly minHeaderMm: number;
  readonly minBranchMm: number;
  readonly d1Mm: number;
  readonly d2Mm: number;
  readonly l4Mm: number;
  readonly a1Mm2: number;
  readonly a2Mm2: number;
  readonly a3Mm2: number;
  readonly a4Mm2: number;
  readonly padNeeded: boolean;
  readonly padThicknessMm: number;
  /** Smallest pad outside diameter that closes A1 (null when no pad is needed or it does not fit the zone). */
  readonly padOutsideDiameterMm: number | null;
  /** Why no pad design is given: the header or branch is thinner than pressure design asks, or the pad would leave the reinforcement zone. */
  readonly problem: string | null;
  /** The stress ratios applied to A3 and A4 (1 when the branch / pad allowable is not lower than the header's). */
  readonly branchStressRatio: number;
  readonly padStressRatio: number;
  /** Walls with t >= D / 6 (304.1.2(b)): the thickness equation is outside its range. */
  readonly warnings: readonly string[];
}

const positive0 = (value: number): number => (value > 0 ? value : 0);

/** The area replacement of one branch connection. */
export function designPad(input: PadInput): PadDesign {
  const denominator = 2 * (input.allowableStressMPa * input.jointEfficiency * input.weldStrengthReduction + input.pressureMPa * input.y);
  const branchStress = input.branchAllowableStressMPa ?? input.allowableStressMPa;
  const branchDenominator = 2 * (branchStress * input.jointEfficiency * input.weldStrengthReduction + input.pressureMPa * input.y);
  const [tHeader, tBranch] = [
    (input.pressureMPa * input.headerOdMm) / denominator,
    (input.pressureMPa * input.branchOdMm) / branchDenominator,
  ];
  const branchRatio = Math.min(1, branchStress / input.allowableStressMPa);
  const padRatio = Math.min(1, (input.padAllowableStressMPa ?? input.allowableStressMPa) / input.allowableStressMPa);
  const warnings = [
    ...(tHeader >= input.headerOdMm / 6
      ? [`header t = ${+tHeader.toFixed(2)} mm >= D / 6 (304.1.2(b)): the thickness equation needs special consideration`]
      : []),
    ...(tBranch >= input.branchOdMm / 6
      ? [`branch t = ${+tBranch.toFixed(2)} mm >= D / 6 (304.1.2(b)): the thickness equation needs special consideration`]
      : []),
  ];
  const [minHeader, minBranch] = [input.headerWallMm * (1 - input.millTolerance), input.branchWallMm * (1 - input.millTolerance)];
  const c = input.allowanceMm;
  const d1 = input.branchOdMm - 2 * (minBranch - c);
  const d2 = Math.min(Math.max(d1, minBranch - c + (minHeader - c) + d1 / 2), input.headerOdMm);
  const padThickness = input.padThicknessMm ?? minHeader;
  const a1 = tHeader * d1;
  const a2 = positive0((2 * d2 - d1) * (minHeader - tHeader - c));
  const l4 = Math.min(2.5 * (minHeader - c), 2.5 * (minBranch - c) + padThickness);
  const a3 = positive0(2 * l4 * (minBranch - tBranch - c)) * branchRatio;
  const padNeeded = a2 + a3 < a1;
  const base = {
    requiredHeaderMm: tHeader,
    requiredBranchMm: tBranch,
    minHeaderMm: minHeader,
    minBranchMm: minBranch,
    d1Mm: d1,
    d2Mm: d2,
    l4Mm: l4,
    a1Mm2: a1,
    a2Mm2: a2,
    a3Mm2: a3,
    padNeeded,
    padThicknessMm: padThickness,
    branchStressRatio: branchRatio,
    padStressRatio: padRatio,
    warnings,
  };
  if (!(d1 > 0) || !(minHeader - c > 0) || !(minBranch - c > 0))
    return { ...base, a4Mm2: 0, padOutsideDiameterMm: null, problem: 'the walls leave nothing after the allowance and the mill tolerance' };
  if (minHeader - c < tHeader || minBranch - c < tBranch)
    return {
      ...base,
      a4Mm2: 0,
      padOutsideDiameterMm: null,
      problem: 'the header or the branch wall is thinner than the pressure design thickness: a pad does not cure that',
    };
  if (!padNeeded) return { ...base, a4Mm2: 0, padOutsideDiameterMm: null, problem: null };
  const diameter = input.branchOdMm + (a1 - a2 - a3) / (padThickness * padRatio);
  if (diameter > 2 * d2)
    return {
      ...base,
      a4Mm2: 0,
      padOutsideDiameterMm: null,
      problem: `the pad would be ${+diameter.toFixed(1)} mm wide, outside the reinforcement zone (${+(2 * d2).toFixed(1)} mm): use a thicker pad`,
    };
  return { ...base, a4Mm2: (diameter - input.branchOdMm) * padThickness * padRatio, padOutsideDiameterMm: diameter, problem: null };
}
