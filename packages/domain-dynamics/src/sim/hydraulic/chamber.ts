/**
 * One step of the compressible chamber behind a meter-in orifice (PHY-23 DRV-V1), implicit midpoint rule:
 *   dp/dt = (beta / V) (Q - dV/dt),  Q = c sign(ps - p) sqrt(|ps - p|),  c = opening Cd Av sqrt(2 / rho)
 * With q the chamber pressure at the step midpoint and p1 = 2 q - p0, the step is  u|u| + (k c / 2) u = (ps - p0) + (k / 2) dV/dt  with
 * u = sign(ps - q) sqrt(|ps - q|), k = beta dt / V: a quadratic in u, solved in closed form (no iteration, A-stable, any flow direction).
 * Energy of the step, J: supply ps Q dt = orifice loss (ps - q) Q dt + compression q (Q dt - dV) + work q dV; the compression term equals V (p1² - p0²) / (2 beta).
 * Cavitation: the oil column cannot pull. When the solved pressure falls below tank (or a void is still open) the pressure is held at 0, the flow is the
 * orifice's own (c sqrt(ps - q), no oil is created) and the volume the piston opened that the oil could not fill grows a void:
 * void1 = void0 + dV - Q dt - V p0 / beta; the pressure stays 0 until the void is refilled, the surplus then compresses the oil. Mass: Q dt = dV + V (p1 - p0) / beta - (void1 - void0).
 * A void still open is extra volume to fill: the closed-form step above runs with the rate dV/dt + void0/dt, so the step that refills it (p1 >= 0) is solved implicitly at its own
 * midpoint (p0 + p1) / 2, not at p0 / 2; only a step that ends at tank pressure with the void still open uses the orifice flow at p0 / 2.
 * Energy books: the compression entry is the state function V (p1² - p0²) / (2 beta), never a residual. What is left of the supply after the loss, the piston work and
 * the compression (zero without a void; mid · (void growth) at onset, minus mid · (void refilled) at refill: the oil moving into / out of a void at tank pressure) is
 * a cavity loss, booked with the orifice loss so the ledger still closes.
 */

/** A void below this fraction of the chamber volume is rounding, not cavitation: it does not count as a cavitated step (HYD_CAVITATION). */
export const HYD_CAVITATION_FLOOR = 1e-9;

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
  const u = signedRoot((k * flowCoefficient) / 2, supplyPa - p0 + (k * (volumeRateM3s + voidM3 / dt)) / 2);
  const solvedMid = supplyPa - u * Math.abs(u);
  const solvedEnd = 2 * solvedMid - p0;
  const cavitating = solvedEnd < 0;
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

/** The step with its energy books: supply, orifice (+ cavity) loss, piston work and the compression as a state function. */
function finish(input: ChamberStepInput, solved: Solved): ChamberStep {
  const { pressurePa: p0, supplyPa, volumeRateM3s, volumeM3, bulkModulusPa, dt } = input;
  const supplyJ = supplyPa * solved.flowM3s * dt;
  const workJ = solved.midPressurePa * volumeRateM3s * dt;
  const compressionJ = (volumeM3 * (solved.pressurePa * solved.pressurePa - p0 * p0)) / (2 * bulkModulusPa);
  const orificeJ = (supplyPa - solved.midPressurePa) * solved.flowM3s * dt;
  const cavityJ = supplyJ - orificeJ - workJ - compressionJ;
  return { ...solved, supplyJ, orificeLossJ: orificeJ + cavityJ, workJ, compressionJ };
}
