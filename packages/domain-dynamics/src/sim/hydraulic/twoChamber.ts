/**
 * The two-chamber step of a meter_out cylinder with `inletCompressibility` (PHY-23 DRV-V1, 13.53): the feeding (inlet) chamber and the outlet chamber are both pressure states stepped
 * by the implicit-midpoint chamber law of `chamber.ts` (`stepChamber`: closed form per chamber, check valve, pump limit, cavitation / void, relief, leakage), each with its own volume,
 * volume rate (the piston velocity, an input of the step) and the bulk modulus. The inlet is fed from the supply through its orifice, the outlet drains to tank through the metering orifice.
 * Coupling: the piston velocity (the engine integrates the force of both pressures) and the piston-seal leakage Gs (q_other - q) into each chamber.
 * Without a seal (Gs = 0) the two steps are independent: each chamber is solved once. With Gs > 0, with q1 / q2 the midpoint pressures of the inlet / outlet:
 *   q1 = F1(q2): the inlet step with the seal's other pressure q2, nondecreasing in q2; q2 = F2(q1): likewise, nondecreasing in q1; the fixed point of  Phi(q2) = F2(F1(q2))  is the step.
 * Phi is continuous and nondecreasing, Phi(0) >= 0 (midpoint pressures are >= 0) and Phi(h) <= h for h large (the dependence on q2 is sublinear: every chamber's slope in the other pressure
 * is Gs k / 2 / (1 + Gs k / 2 + ...) < 1), so g(q2) = Phi(q2) - q2 changes sign on [0, h] with h found by doubling, and a fixed number of bisections (2^-60 of the bracket, below
 * rounding) lands on a fixed point, deterministic and exact to the double precision; where the slope of Phi is < 1 (every closed-form branch) it is the unique one. A coupled Newton step
 * would have to follow the void / onset / pump-limit branches of both chambers; the bisection reuses the single-chamber solver whole, so every branch (and its energy books) stays proven.
 * Energy books of the pair (J): the seal moves oil from one chamber to the other, each `stepChamber` books it as supply `pO Qs dt` and loss `Gs (pO - q)² dt`; the pair books the seal loss once
 * (Gs (q2 - q1)² dt) and no seal supply, so  valve supply = orifice + leakage + relief + seal loss + piston work + compression  with piston work = q1 dV1 + q2 dV2 (see `pairBooks`).
 */

import { stepChamber, type ChamberStep, type ChamberStepInput } from './chamber';

/** Bisections of the coupled midpoint pressure: 2^-60 of the bracket. */
const COUPLING_BISECTIONS = 60;
/** Doublings of the upper bracket of the outlet pressure (an overrunning load can raise it many times above the supply). */
const MAX_DOUBLINGS = 200;

export interface TwoChamberInput {
  /** The feeding chamber: supply = the supply pressure, flow coefficient of the inlet orifice, check valve / pump limit. No `seal` (set here). */
  readonly inlet: ChamberStepInput;
  /** The outlet chamber: supply 0 (tank), the metering orifice, leakage and relief valve. No `seal` (set here). */
  readonly outlet: ChamberStepInput;
  /** Piston-seal conductance between the chambers, m³/s per Pa (0 = none). */
  readonly sealM3sPerPa: number;
}

export interface TwoChamberStep {
  readonly inlet: ChamberStep;
  readonly outlet: ChamberStep;
}

export function stepTwoChambers(input: TwoChamberInput): TwoChamberStep {
  const conductance = input.sealM3sPerPa;
  if (!(conductance > 0)) return { inlet: stepChamber(input.inlet), outlet: stepChamber(input.outlet) };
  const inletAt = (outletPa: number): ChamberStep =>
    stepChamber({ ...input.inlet, seal: { m3sPerPa: conductance, otherPressurePa: outletPa } });
  const outletAt = (inletPa: number): ChamberStep =>
    stepChamber({ ...input.outlet, seal: { m3sPerPa: conductance, otherPressurePa: inletPa } });
  const phi = (outletPa: number): number => outletAt(inletAt(outletPa).midPressurePa).midPressurePa;
  let high = Math.max(input.outlet.pressurePa, input.inlet.pressurePa, input.inlet.supplyPa, 1);
  for (let doubling = 0; doubling < MAX_DOUBLINGS && phi(high) > high; doubling++) high *= 2;
  let low = 0;
  for (let pass = 0; pass < COUPLING_BISECTIONS; pass++) {
    const middle = (low + high) / 2;
    if (phi(middle) > middle) low = middle;
    else high = middle;
  }
  const inlet = inletAt((low + high) / 2);
  return { inlet, outlet: outletAt(inlet.midPressurePa) };
}

export interface PairBooks {
  /** Energy the supply gives through the inlet valve / pump, J. */
  readonly supplyJ: number;
  /** Orifice, cavity, pump relief, leakage, relief and seal losses (seal counted once), J. */
  readonly lossJ: number;
  readonly sealLossJ: number;
  readonly compressionJ: number;
  /** Work of the two pressures on the piston, q1 dV1 + q2 dV2, J. */
  readonly workJ: number;
}

/** The energy books of the pair: what `stepChamber` booked per chamber, without the seal's double count (its pO Qs supply and its loss, once). */
export function pairBooks(pair: TwoChamberStep, dt: number, sealPresent: boolean): PairBooks {
  const { inlet, outlet } = pair;
  const sealSupply = (step: ChamberStep, other: number): number => (sealPresent ? other * step.sealFlowM3s * dt : 0);
  const supplyJ = inlet.supplyJ - sealSupply(inlet, outlet.midPressurePa) + (outlet.supplyJ - sealSupply(outlet, inlet.midPressurePa));
  const sealLossJ = sealPresent ? inlet.sealLossJ : 0;
  const lossJ =
    inlet.orificeLossJ +
    outlet.orificeLossJ +
    inlet.leakageLossJ +
    outlet.leakageLossJ +
    inlet.reliefLossJ +
    outlet.reliefLossJ +
    sealLossJ;
  return { supplyJ, lossJ, sealLossJ, compressionJ: inlet.compressionJ + outlet.compressionJ, workJ: inlet.workJ + outlet.workJ };
}
