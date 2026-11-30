/**
 * One step of the compressible chamber behind a meter-in orifice (PHY-23 DRV-V1), implicit midpoint rule:
 *   dp/dt = (beta / V) (Q - dV/dt),  Q = c sign(ps - p) sqrt(|ps - p|),  c = opening Cd Av sqrt(2 / rho)
 * With q the chamber pressure at the step midpoint and p1 = 2 q - p0, the step is  u|u| + (k c / 2) u = (ps - p0) + (k / 2) dV/dt  with
 * u = sign(ps - q) sqrt(|ps - q|), k = beta dt / V: a quadratic in u, solved in closed form (no iteration, A-stable, any flow direction).
 * Energy of the step, J: supply ps Q dt = orifice loss (ps - q) Q dt + compression q (Q dt - dV) + work q dV; the compression term equals V (p1² - p0²) / (2 beta).
 * Cavitation: the oil column cannot pull. When the solved pressure falls below tank (or a void is still open) the pressure is held at 0, the flow is the
 * orifice's own (c sqrt(ps - q), no oil is created) and the volume the piston opened that the oil could not fill grows a void:
 * void1 = void0 + dV - Q dt - V p0 / beta; the pressure stays 0 until the void is refilled, the surplus then compresses the oil. Mass: Q dt = dV + V (p1 - p0) / beta + (void1 - void0).
 * The compression entry of a step is what is left of the supply after the loss and the piston work (equal to q V (p1 - p0) / beta when no void is involved).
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
  /** Void (vapour / air) volume left by an earlier cavitation, m³; 0 when none. */
  readonly voidM3: number;
  readonly dt: number;
}

export interface ChamberStep {
  /** Pressure at the end of the step, Pa (never below tank, 0 gauge). */
  readonly pressurePa: number;
  /** Pressure at the step midpoint, Pa: the one the piston force uses. */
  readonly midPressurePa: number;
  /** Mean flow into the chamber, m³/s (negative = back to the supply). */
  readonly flowM3s: number;
  /** True when the pressure was held at tank (the oil column cannot pull: cavitation, or a void still open). */
  readonly cavitated: boolean;
  /** Void volume at the end of the step, m³. */
  readonly voidM3: number;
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
  const { pressurePa: p0, supplyPa, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, voidM3, dt } = input;
  const k = (bulkModulusPa * dt) / volumeM3;
  const u = signedRoot((k * flowCoefficient) / 2, supplyPa - p0 + (k * volumeRateM3s) / 2);
  const solvedMid = supplyPa - u * Math.abs(u);
  const solvedEnd = 2 * solvedMid - p0;
  const cavitating = voidM3 > 0 || solvedEnd < 0;
  if (!cavitating)
    return finish(input, { pressurePa: solvedEnd, midPressurePa: solvedMid, flowM3s: flowCoefficient * u, cavitated: false, voidM3: 0 });
  // orifice-limited flow at the midpoint pressure of a chamber falling to tank
  const mid = p0 / 2;
  const drop = supplyPa - mid;
  const flowM3s = flowCoefficient * Math.sign(drop) * Math.sqrt(Math.abs(drop));
  const open = voidM3 + volumeRateM3s * dt - flowM3s * dt - (volumeM3 * p0) / bulkModulusPa;
  const pressurePa = open > 0 ? 0 : (-open * bulkModulusPa) / volumeM3;
  return finish(input, { pressurePa, midPressurePa: (p0 + pressurePa) / 2, flowM3s, cavitated: true, voidM3: Math.max(0, open) });
}

type Solved = Pick<ChamberStep, 'pressurePa' | 'midPressurePa' | 'flowM3s' | 'cavitated' | 'voidM3'>;

/** The step with its energy books: supply, orifice loss, piston work and the remainder as compression. */
function finish(input: ChamberStepInput, solved: Solved): ChamberStep {
  const { supplyPa, volumeRateM3s, dt } = input;
  const supplyJ = supplyPa * solved.flowM3s * dt;
  const orificeLossJ = (supplyPa - solved.midPressurePa) * solved.flowM3s * dt;
  const workJ = solved.midPressurePa * volumeRateM3s * dt;
  return { ...solved, supplyJ, orificeLossJ, workJ, compressionJ: supplyJ - orificeLossJ - workJ };
}
