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
  /** Piston-seal leakage to the chamber on the other side of the piston: conductance m³/s per Pa and that chamber's pressure, Pa gauge (0 for tank); absent = none. */
  readonly seal?: { readonly m3sPerPa: number; readonly otherPressurePa: number };
  /** Check valve in series with the valve at the supply (no flow back to the supply): cracking pressure, Pa; absent = no check. */
  readonly checkCrackingPa?: number;
  /** Pump flow limit (fixed displacement, relief at the supply pressure), m³/s; absent = the supply delivers any flow. */
  readonly pumpMaxM3s?: number;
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
  /** Mean flow into the chamber through the piston seal over the step, m³/s (negative = out). */
  readonly sealFlowM3s: number;
  /** Energy dissipated by the piston seal, Gs (pO - q)² dt >= 0, J (not part of `orificeLossJ`). */
  readonly sealLossJ: number;
  /** Energy of the surplus pump flow over the pump relief, J (>= 0; 0 without a pump limit or when the limit binds). */
  readonly pumpReliefLossJ: number;
  readonly compressionJ: number;
  readonly workJ: number;
}

/** Root u of u|u| + a u = r (a >= 0): the signed square root of the orifice drop. */
function signedRoot(a: number, r: number): number {
  return r >= 0 ? (-a + Math.sqrt(a * a + 4 * r)) / 2 : -((-a + Math.sqrt(a * a - 4 * r)) / 2);
}

/** Flows at chamber pressure `pressure`, m³/s: out to tank by the leakage and the relief valve, and in through the piston seal. */
function lossFlows(input: ChamberStepInput, pressure: number): { readonly leak: number; readonly relief: number; readonly seal: number } {
  const leak = input.leakM3sPerPa === undefined ? 0 : input.leakM3sPerPa * pressure;
  const relief = input.relief === undefined ? 0 : input.relief.m3sPerPa * Math.max(0, pressure - input.relief.crackingPa);
  const seal = input.seal === undefined ? 0 : input.seal.m3sPerPa * (input.seal.otherPressurePa - pressure);
  return { leak, relief, seal };
}

/** Bounds of the flow into the chamber: no back flow with a check valve, at most the pump flow. */
interface FlowLimits {
  readonly low: number;
  readonly high: number;
}

interface Midpoint {
  readonly mid: number;
  readonly flow: number;
  /** The pump limit binds: the flow is the pump's. */
  readonly saturated: boolean;
}

/** The midpoint with the flow held at `flow` (a bound): linear, q = (2 p0 + k (flow - rate + h)) / (2 + k g). */
function fixedFlowMidpoint(input: ChamberStepInput, g: number, h: number, flow: number, saturated: boolean): Midpoint {
  const k = (input.bulkModulusPa * input.dt) / input.volumeM3;
  const rate = input.volumeRateM3s + input.voidM3 / input.dt;
  return { mid: (2 * input.pressurePa + k * (flow - rate + h)) / (2 + k * g), flow, saturated };
}

/** The closed-form midpoint solve of the step for the linear loss `g q - h` (leakage + an open relief valve + the seal), the flow kept inside `limits`. */
function solveMidpoint(input: ChamberStepInput, g: number, h: number, limits: FlowLimits): Midpoint {
  const { pressurePa: p0, supplyPa, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, voidM3, dt } = input;
  const k = (bulkModulusPa * dt) / volumeM3;
  let u: number;
  if (g === 0 && h === 0) u = signedRoot((k * flowCoefficient) / 2, supplyPa - p0 + (k * (volumeRateM3s + voidM3 / dt)) / 2);
  else {
    const divisor = 2 + k * g;
    u = signedRoot(
      (k * flowCoefficient) / divisor,
      (2 * (supplyPa - p0) + k * g * supplyPa - k * h + k * (volumeRateM3s + voidM3 / dt)) / divisor,
    );
  }
  const flow = flowCoefficient * u;
  if (flow < limits.low) return fixedFlowMidpoint(input, g, h, limits.low, false);
  if (flow > limits.high) return fixedFlowMidpoint(input, g, h, limits.high, true);
  return { mid: supplyPa - u * Math.abs(u), flow, saturated: false };
}

/** The midpoint of the step: the unrelieved solve, or the relieved one when that lands above the cracking pressure (the loss is continuous and increasing, so one of them is the root). */
function solveStep(input: ChamberStepInput, g: number, h: number, limits: FlowLimits): Midpoint {
  const closed = solveMidpoint(input, g, h, limits);
  const relief = input.relief;
  if (relief === undefined || closed.mid <= relief.crackingPa) return closed;
  return solveMidpoint(input, g + relief.m3sPerPa, h + relief.m3sPerPa * relief.crackingPa, limits);
}

export function stepChamber(input: ChamberStepInput): ChamberStep {
  const { pressurePa: p0, flowCoefficient, bulkModulusPa, volumeM3, volumeRateM3s, voidM3, dt } = input;
  const crack = input.checkCrackingPa === undefined ? 0 : input.checkCrackingPa;
  // the orifice sees the supply minus the check's cracking drop (a back flow is stopped, never reversed)
  const solving: ChamberStepInput = input.checkCrackingPa === undefined ? input : { ...input, supplyPa: input.supplyPa - crack };
  const limits: FlowLimits = {
    low: input.checkCrackingPa === undefined ? -Infinity : 0,
    high: input.pumpMaxM3s === undefined ? Infinity : input.pumpMaxM3s,
  };
  const g = (input.leakM3sPerPa === undefined ? 0 : input.leakM3sPerPa) + (input.seal === undefined ? 0 : input.seal.m3sPerPa);
  const h = input.seal === undefined ? 0 : input.seal.m3sPerPa * input.seal.otherPressurePa;
  const solved = solveStep(solving, g, h, limits);
  const solvedEnd = 2 * solved.mid - p0;
  if (solvedEnd >= 0)
    return finish(
      input,
      { pressurePa: solvedEnd, midPressurePa: solved.mid, flowM3s: solved.flow, cavitated: false, voidM3: 0 },
      solved.saturated,
      crack,
    );
  const rate = volumeRateM3s + voidM3 / dt;
  const rawAt = (mid: number): number => {
    const drop = solving.supplyPa - mid;
    return flowCoefficient * Math.sign(drop) * Math.sqrt(Math.abs(drop));
  };
  const flowAt = (mid: number): number => Math.min(limits.high, Math.max(limits.low, rawAt(mid)));
  // mid solves f(mid) = mid (rate - Q(mid) + L(mid)) - V p0² / (2 beta dt) = 0 (pbar = p0 tau / 2 dt with tau V p0 / (beta (rate - Q + L(pbar))), L = leakage + relief - seal flow): f is increasing where the fill is positive,
  // f(0) < 0, so a fixed bisection on [0, p0 / 2] is exact and deterministic; f(p0 / 2) <= 0 means the pressure does not reach tank within the step (tau = dt, mid = p0 / 2)
  const target = (volumeM3 * p0 * p0) / (2 * bulkModulusPa * dt);
  const lost = (mid: number): number => {
    const flows = lossFlows(input, mid);
    return flows.leak + flows.relief - flows.seal;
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
  return finish(
    input,
    { pressurePa: 0, midPressurePa: mid, flowM3s, cavitated: true, voidM3: Math.max(0, open) },
    rawAt(mid) > limits.high,
    crack,
  );
}

type Solved = Pick<ChamberStep, 'pressurePa' | 'midPressurePa' | 'flowM3s' | 'cavitated' | 'voidM3'>;

/** The step with its energy books: supply, orifice (+ cavity) loss, piston work and the compression work. */
function finish(input: ChamberStepInput, solved: Solved, saturated: boolean, crackingPa: number): ChamberStep {
  const { pressurePa: p0, supplyPa, volumeRateM3s, volumeM3, bulkModulusPa, dt, flowCoefficient } = input;
  const flow = solved.flowM3s;
  // a binding pump limit runs the pump at the pressure that pushes Qmax through check + orifice; else it runs at the supply pressure delivering Qmax (surplus over its relief)
  const pump = input.pumpMaxM3s;
  const upstreamPa = saturated ? solved.midPressurePa + crackingPa + (flow / flowCoefficient) ** 2 : supplyPa;
  const pumpFlow = pump === undefined ? flow : saturated ? flow : pump;
  const valveSupplyJ = pump === undefined ? supplyPa * flow * dt : upstreamPa * pumpFlow * dt;
  const pumpReliefLossJ = pump === undefined || saturated ? 0 : supplyPa * (pump - flow) * dt;
  const workJ = solved.midPressurePa * volumeRateM3s * dt;
  const compressionJ = (volumeM3 * (solved.pressurePa * solved.pressurePa - p0 * p0)) / (2 * bulkModulusPa);
  const orificeJ = ((pump === undefined ? supplyPa : upstreamPa) - solved.midPressurePa) * flow * dt;
  const flows = lossFlows(input, solved.midPressurePa);
  const leakageLossJ = flows.leak * solved.midPressurePa * dt;
  const reliefLossJ = flows.relief * solved.midPressurePa * dt;
  const sealPa = input.seal === undefined ? 0 : input.seal.otherPressurePa;
  const sealSupplyJ = sealPa * flows.seal * dt;
  const sealLossJ = flows.seal * (sealPa - solved.midPressurePa) * dt;
  const supplyJ = input.seal === undefined ? valveSupplyJ : valveSupplyJ + sealSupplyJ;
  const cavityJ = supplyJ - orificeJ - pumpReliefLossJ - workJ - compressionJ - leakageLossJ - reliefLossJ - sealLossJ;
  return {
    ...solved,
    leakFlowM3s: flows.leak,
    reliefFlowM3s: flows.relief,
    sealFlowM3s: flows.seal,
    supplyJ,
    orificeLossJ: orificeJ + cavityJ + pumpReliefLossJ,
    leakageLossJ,
    reliefLossJ,
    sealLossJ,
    pumpReliefLossJ,
    workJ,
    compressionJ,
  };
}
