/** Closed-form parts of the pin-loaded lug method (Bruhn / Air Force stress manual style): areas, allowables, margins. N, mm, MPa. */

import { pow } from '@lib/pow';

export interface LugInput {
  readonly widthMm: number;
  readonly edgeMm: number;
  readonly holeDiameterMm: number;
  readonly thicknessMm: number;
  readonly ftuMpa: number;
  readonly ftyMpa: number | undefined;
  readonly fsuMpa: number | undefined;
  readonly kt: number;
  readonly kbru: number;
  readonly yieldC: number | undefined;
  readonly axialLimitN: number;
  readonly transverseLimitN: number | undefined;
  readonly transverseAllowableN: number | undefined;
  readonly factors: { readonly ultimate: number; readonly yield: number | undefined; readonly fitting: number };
}

interface LugMargin {
  readonly criterion: 'lug_axial_ultimate' | 'lug_axial_yield' | 'lug_combined_ultimate';
  readonly ms: number;
  readonly equation: string;
}

export interface LugResult {
  readonly areas: { readonly netTensionMm2: number; readonly bearingMm2: number; readonly shearOutMm2: number };
  readonly allowablesN: {
    readonly netTension: number;
    readonly bearing: number;
    readonly shearOut: number | null;
    readonly axialYield: number | null;
  };
  readonly governing: 'net_tension' | 'bearing' | 'shear_out';
  readonly axialAllowableN: number;
  readonly axialRatio: number;
  readonly transverseRatio: number | null;
  readonly margins: readonly LugMargin[];
}

/** Half-angle (deg) of the two shear-out planes of the classical shear tear-out area. */
const SHEAR_OUT_ANGLE_DEG = 40;
/** Exponent of the axial / transverse interaction `Ra^1.6 + Rtr^1.6 = 1`. */
const INTERACTION_EXPONENT = 1.6;

/** First geometric problem of a lug (hole larger than the width, edge shorter than the hole radius, non-positive size), or null. */
export function lugGeometryProblem(input: LugInput): string | null {
  const { widthMm, edgeMm, holeDiameterMm: d, thicknessMm } = input;
  if (![widthMm, edgeMm, d, thicknessMm].every((value) => Number.isFinite(value) && value > 0))
    return 'widthMm, edgeMm, holeDiameterMm and thicknessMm must be finite and > 0';
  if (d >= widthMm) return `holeDiameterMm ${d} must be < widthMm ${widthMm} (no net section otherwise)`;
  if (edgeMm <= d / 2) return `edgeMm ${edgeMm} must exceed the hole radius ${d / 2} (the edge distance runs from the hole centre)`;
  return null;
}

/** Areas, allowables and margins (all the lug efficiency factors are inputs: the chart values are not tabulated here). */
export function evaluateLug(input: LugInput): LugResult {
  const { thicknessMm: t, holeDiameterMm: d, ftuMpa, factors } = input;
  const netTensionMm2 = t * (input.widthMm - d);
  const bearingMm2 = d * t;
  const shearOutMm2 = 2 * t * (input.edgeMm - (d / 2) * Math.cos((SHEAR_OUT_ANGLE_DEG * Math.PI) / 180));
  const netTension = input.kt * ftuMpa * netTensionMm2;
  const bearing = input.kbru * ftuMpa * bearingMm2;
  const shearOut = input.fsuMpa === undefined ? null : input.fsuMpa * shearOutMm2;
  const candidates: ReadonlyArray<readonly [LugResult['governing'], number]> = [
    ['net_tension', netTension],
    ['bearing', bearing],
    ...(shearOut === null ? [] : ([['shear_out', shearOut]] as const)),
  ];
  const [governing, axialAllowableN] = candidates.reduce((best, entry) => (entry[1] < best[1] ? entry : best));
  const axialYield =
    input.yieldC === undefined || input.ftyMpa === undefined ? null : input.yieldC * (input.ftyMpa / ftuMpa) * axialAllowableN;
  const factored = factors.fitting * factors.ultimate * input.axialLimitN;
  const axialRatio = factored / axialAllowableN;
  const transverseRatio =
    input.transverseLimitN === undefined || input.transverseAllowableN === undefined
      ? null
      : (factors.fitting * factors.ultimate * input.transverseLimitN) / input.transverseAllowableN;
  const margins: LugMargin[] = [
    { criterion: 'lug_axial_ultimate', ms: 1 / axialRatio - 1, equation: 'MS = P_allow / (FF x FS_u x P) - 1' },
  ];
  if (axialYield !== null && factors.yield !== undefined)
    margins.push({
      criterion: 'lug_axial_yield',
      ms: axialYield / (factors.fitting * factors.yield * input.axialLimitN) - 1,
      equation: 'MS = C (Ftyx / Ftux) Pu / (FF x FS_y x P) - 1 (Bruhn yield, C from the yield-factor chart)',
    });
  if (transverseRatio !== null)
    margins.push({
      criterion: 'lug_combined_ultimate',
      ms: 1 / pow(pow(axialRatio, INTERACTION_EXPONENT) + pow(transverseRatio, INTERACTION_EXPONENT), 1 / INTERACTION_EXPONENT) - 1,
      equation: 'MS = 1 / (Ra^1.6 + Rtr^1.6)^(1/1.6) - 1',
    });
  return {
    areas: { netTensionMm2, bearingMm2, shearOutMm2 },
    allowablesN: { netTension, bearing, shearOut, axialYield },
    governing,
    axialAllowableN,
    axialRatio,
    transverseRatio,
    margins,
  };
}
