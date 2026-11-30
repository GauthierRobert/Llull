/**
 * One step of the compressible chamber behind a meter-in orifice (PHY-23 DRV-V1), implicit midpoint rule:
 *   dp/dt = (beta / V) (Q - dV/dt),  Q = c sign(ps - p) sqrt(|ps - p|),  c = opening Cd Av sqrt(2 / rho)
 * With q the chamber pressure at the step midpoint and p1 = 2 q - p0, the step is  u|u| + (k c / 2) u = (ps - p0) + (k / 2) dV/dt  with
 * u = sign(ps - q) sqrt(|ps - q|), k = beta dt / V: a quadratic in u, solved in closed form (no iteration, A-stable, any flow direction).
 * Energy of the step, J: supply ps Q dt = orifice loss (ps - q) Q dt + compression q (Q dt - dV) + work q dV; the compression term equals V (p1² - p0²) / (2 beta).
 */

export interface ChamberStepInput {
  /** Chamber pressure at the start of the step, Pa gauge. */
  readonly pressurePa: number;
  readonly supplyPa: number;
  /** opening · Cd · Av · sqrt(2 / rho), m³/s per sqrt(Pa). */
  readonly flowCoefficient: number;
  readonly bulkModulusPa: number;
  /** Chamber volume at the step midpoint, m³. */
  readonly volumeM3: number;
  /** Rate of change of the chamber volume (piston motion), m³/s. */
  readonly volumeRateM3s: number;
  readonly dt: number;
}

export interface ChamberStep {
  /** Pressure at the end of the step, Pa (never below tank, 0 gauge). */
  readonly pressurePa: number;
  /** Pressure at the step midpoint, Pa: the one the piston force uses. */
  readonly midPressurePa: number;
  /** Mean flow into the chamber, m³/s (negative = back to the supply). */
  readonly flowM3s: number;
  /** True when the pressure fell to tank (the oil column cannot pull: cavitation) and was held there. */
  readonly cavitated: boolean;
  /** Energy of the step, J. */
  readonly supplyJ: number;
  readonly orificeLossJ: number;
  readonly compressionJ: number;
  readonly workJ: number;
}

/** Root u of u|u| + a u = r (a >= 0): the signed square root of the orifice drop. */
function signedRoot(a: number, r: number): number {
  return r >= 0 ? (-a + Math.sqrt(a * a + 4 * r)) / 2 : -((-a + Math.sqrt(a * a - 4 * r)) / 2);
}

export function stepChamber(input: ChamberStepInput): ChamberStep {
  const { pressurePa: p0, supplyPa, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, dt } = input;
  const k = (bulkModulusPa * dt) / volumeM3;
  const u = signedRoot((k * flowCoefficient) / 2, supplyPa - p0 + (k * volumeRateM3s) / 2);
  const solvedMid = supplyPa - u * Math.abs(u);
  const solvedEnd = 2 * solvedMid - p0;
  const cavitated = solvedEnd < 0;
  const pressurePa = cavitated ? 0 : solvedEnd;
  const midPressurePa = cavitated ? p0 / 2 : solvedMid;
  const stored = (volumeM3 * (pressurePa - p0)) / bulkModulusPa;
  const flowM3s = cavitated ? volumeRateM3s + stored / dt : flowCoefficient * u;
  const compressed = flowM3s * dt - volumeRateM3s * dt;
  return {
    pressurePa,
    midPressurePa,
    flowM3s,
    cavitated,
    supplyJ: supplyPa * flowM3s * dt,
    orificeLossJ: (supplyPa - midPressurePa) * flowM3s * dt,
    compressionJ: midPressurePa * compressed,
    workJ: midPressurePa * volumeRateM3s * dt,
  };
}
