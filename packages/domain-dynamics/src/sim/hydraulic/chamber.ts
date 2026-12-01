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
 * Onset step (the pressure reaches tank at tau <= dt, then a void grows): the pressure falls linearly p0 -> 0 over tau = min(dt, V p0 / (beta (dV/dt + void0/dt - Q))) and is 0 after, so the
 * energy-consistent mean pressure of the step is pbar = p0 tau / (2 dt); the piston force, the work and Q (c sqrt(ps - pbar); pbar solved by 60 bisections) use it, and the
 * books close exactly there (no energy is created by the void).
 * Energy books: the compression entry is the compression work of the chamber law V p dp / beta at the midpoint volume, V (p1² - p0²) / (2 beta) (it does not telescope when V changes).
 * What is left of the supply after the loss, the piston work and the compression is the cavity loss, booked with the orifice loss so the ledger closes: zero without a void and at
 * onset, and mid · void0 >= 0 at the step that refills a void (the collapse of the void against the rising pressure).
 * Leakage (laminar, chamber to tank, Q_leak = Cl p): a linear loss at the midpoint pressure, so the step becomes
 *   u|u| + (k c / D) u = (2 (ps - p0) + k Cl ps + k dV/dt) / D,  D = 2 + k Cl
 * (the same quadratic, closed form; Cl = 0 is the expression above). Energy: the leakage loss Cl q² dt >= 0 joins the books; at onset it is Cl pbar² dt and the void grows
 * by Cl pbar dt more, so supply = orifice loss + leakage loss + work + compression still closes exactly.
 * Relief valve (to tank, Q_r = Kr max(0, p - pc), pc = cracking pressure): the loss is G q - H with G = Cl + Kr, H = Kr pc above pc, so the same closed form runs with that G and H
 * (u|u| + (k c / D) u = (2 (ps - p0) + k G ps - k H + k dV/dt) / D, D = 2 + k G). The loss is continuous and increasing in q: the unrelieved root is the answer when it is <= pc, else the relieved one.
 * The relief loss q Q_r dt >= 0 joins the books like the leakage; at onset the relief flow is part of L(pbar).
 */

/** Bisections of the onset mean pressure on [0, p0 / 2] (the mean pressure depends on the flow, which depends on it): 2^-60 of the bracket, below rounding. */
const ONSET_BISECTIONS = 60;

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
  /** Laminar leakage coefficient of the chamber to tank, m³/s per Pa (Q_leak = Cl p); absent = 0. */
  readonly leakM3sPerPa?: number;
  /** Relief valve of the chamber to tank: opens at `crackingPa` and passes `m3sPerPa` (p - crackingPa), m³/s per Pa; absent = no relief valve. */
  readonly relief?: { readonly crackingPa: number; readonly m3sPerPa: number };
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
  /** Mean leakage flow out of the chamber over the step, m³/s (>= 0). */
  readonly leakFlowM3s: number;
  /** Energy of the step, J. */
  readonly supplyJ: number;
  readonly orificeLossJ: number;
  /** Energy dissipated by the leakage, Cl q² dt >= 0, J (not part of `orificeLossJ`). */
  readonly leakageLossJ: number;
  /** Mean flow through the relief valve over the step, m³/s (>= 0). */
  readonly reliefFlowM3s: number;
  /** Energy dissipated by the relief valve, q Q_relief dt >= 0, J (not part of `orificeLossJ`). */
  readonly reliefLossJ: number;
  readonly compressionJ: number;
  readonly workJ: number;
}

/** Root u of u|u| + a u = r (a >= 0): the signed square root of the orifice drop. */
function signedRoot(a: number, r: number): number {
  return r >= 0 ? (-a + Math.sqrt(a * a + 4 * r)) / 2 : -((-a + Math.sqrt(a * a - 4 * r)) / 2);
}

/** Flow out of the chamber to tank at pressure `pressure`, split into the leakage and the relief valve, m³/s. */
function lossFlows(input: ChamberStepInput, pressure: number): { readonly leak: number; readonly relief: number } {
  const leak = input.leakM3sPerPa === undefined ? 0 : input.leakM3sPerPa * pressure;
  const relief = input.relief === undefined ? 0 : input.relief.m3sPerPa * Math.max(0, pressure - input.relief.crackingPa);
  return { leak, relief };
}

/** The closed-form midpoint solve of the step for the linear loss `g q - h` (leakage + an open relief valve). */
function solveMidpoint(input: ChamberStepInput, g: number, h: number): { readonly u: number; readonly mid: number } {
  const { pressurePa: p0, supplyPa, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, voidM3, dt } = input;
  const k = (bulkModulusPa * dt) / volumeM3;
  if (g === 0 && h === 0) {
    const u = signedRoot((k * flowCoefficient) / 2, supplyPa - p0 + (k * (volumeRateM3s + voidM3 / dt)) / 2);
    return { u, mid: supplyPa - u * Math.abs(u) };
  }
  const divisor = 2 + k * g;
  const u = signedRoot(
    (k * flowCoefficient) / divisor,
    (2 * (supplyPa - p0) + k * g * supplyPa - k * h + k * (volumeRateM3s + voidM3 / dt)) / divisor,
  );
  return { u, mid: supplyPa - u * Math.abs(u) };
}

/** The midpoint of the step: the unrelieved solve, or the relieved one when that lands above the cracking pressure (the loss is continuous and increasing, so one of them is the root). */
function solveStep(input: ChamberStepInput, leak: number): { readonly u: number; readonly mid: number } {
  const closed = solveMidpoint(input, leak, 0);
  const relief = input.relief;
  if (relief === undefined || closed.mid <= relief.crackingPa) return closed;
  return solveMidpoint(input, leak + relief.m3sPerPa, relief.m3sPerPa * relief.crackingPa);
}

export function stepChamber(input: ChamberStepInput): ChamberStep {
  const { pressurePa: p0, supplyPa, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, voidM3, dt } = input;
  const leak = input.leakM3sPerPa === undefined ? 0 : input.leakM3sPerPa;
  const { u, mid: solvedMid } = solveStep(input, leak);
  const solvedEnd = 2 * solvedMid - p0;
  const cavitating = solvedEnd < 0;
  if (!cavitating)
    return finish(input, { pressurePa: solvedEnd, midPressurePa: solvedMid, flowM3s: flowCoefficient * u, cavitated: false, voidM3: 0 });
  const rate = volumeRateM3s + voidM3 / dt;
  const flowAt = (mid: number): number => {
    const drop = supplyPa - mid;
    return flowCoefficient * Math.sign(drop) * Math.sqrt(Math.abs(drop));
  };
  // mid solves f(mid) = mid (rate - Q(mid) + L(mid)) - V p0² / (2 beta dt) = 0 (pbar = p0 tau / 2 dt with tau V p0 / (beta (rate - Q + L(pbar))), L = leakage + relief flow): f is increasing where the fill is positive,
  // f(0) < 0, so a fixed bisection on [0, p0 / 2] is exact and deterministic; f(p0 / 2) <= 0 means the pressure does not reach tank within the step (tau = dt, mid = p0 / 2)
  const target = (volumeM3 * p0 * p0) / (2 * bulkModulusPa * dt);
  const lost = (mid: number): number => {
    const flows = lossFlows(input, mid);
    return flows.leak + flows.relief;
  };
  const f = (mid: number): number => mid * (rate - flowAt(mid) + lost(mid)) - target;
  let [low, high] = [0, p0 / 2];
  if (p0 <= 0) high = 0;
  else if (f(high) > 0)
    for (let pass = 0; pass < ONSET_BISECTIONS; pass++) {
      const middle = (low + high) / 2;
      if (f(middle) > 0) high = middle;
      else low = middle;
    }
  const mid = p0 <= 0 || f(p0 / 2) <= 0 ? high : (low + high) / 2;
  const flowM3s = flowAt(mid);
  const open = voidM3 + volumeRateM3s * dt - flowM3s * dt + lost(mid) * dt - (volumeM3 * p0) / bulkModulusPa;
  return finish(input, { pressurePa: 0, midPressurePa: mid, flowM3s, cavitated: true, voidM3: Math.max(0, open) });
}

type Solved = Pick<ChamberStep, 'pressurePa' | 'midPressurePa' | 'flowM3s' | 'cavitated' | 'voidM3'>;

/** The step with its energy books: supply, orifice (+ cavity) loss, piston work and the compression work. */
function finish(input: ChamberStepInput, solved: Solved): ChamberStep {
  const { pressurePa: p0, supplyPa, volumeRateM3s, volumeM3, bulkModulusPa, dt } = input;
  const supplyJ = supplyPa * solved.flowM3s * dt;
  const workJ = solved.midPressurePa * volumeRateM3s * dt;
  const compressionJ = (volumeM3 * (solved.pressurePa * solved.pressurePa - p0 * p0)) / (2 * bulkModulusPa);
  const orificeJ = (supplyPa - solved.midPressurePa) * solved.flowM3s * dt;
  const flows = lossFlows(input, solved.midPressurePa);
  const leakageLossJ = flows.leak * solved.midPressurePa * dt;
  const reliefLossJ = flows.relief * solved.midPressurePa * dt;
  const cavityJ = supplyJ - orificeJ - workJ - compressionJ - leakageLossJ - reliefLossJ;
  return {
    ...solved,
    leakFlowM3s: flows.leak,
    reliefFlowM3s: flows.relief,
    supplyJ,
    orificeLossJ: orificeJ + cavityJ,
    leakageLossJ,
    reliefLossJ,
    workJ,
    compressionJ,
  };
}
