/** Wheeler load-sequence retardation (PHY-08 TR-FRC-33): cycle-by-cycle growth of a through crack under a variable-amplitude block. */

import { growthRate } from './growthLaws';
import { RUNOUT_CYCLES, type CurvePoint, type GrowthLife, type GrowthStop } from './growthTypes';
import { stressIntensityAt } from './kSolutions';
import type { BlockCycle, GrowthSetup, WheelerSetup } from './setup';
import { pow } from '@lib/pow';

/** Irwin plastic-zone size r_p = Kmax^2 / (alpha pi sigma_y^2) [m]: alpha 1 plane stress, 3 plane strain (K in MPa sqrt(m), sigma_y in MPa). */
export const plasticZoneSize = (kmax: number, sigmaY: number, alpha: number): number => (kmax * kmax) / (alpha * Math.PI * sigmaY * sigmaY);

/**
 * Wheeler factor Cp = (r_p,i / (a_ol + r_p,ol - a_i))^m while the current zone is inside the overload zone, else 1.
 * @invariant 0 < Cp <= 1; `distance` = a_ol + r_p,ol - a_i
 */
export const wheelerFactor = (zone: number, distance: number, exponent: number): number =>
  distance > zone ? pow(zone / distance, exponent) : 1;

const STEP_FRACTION_OF_ZONE = 1;

interface State {
  a: number;
  /** a_ol + r_p,ol: the farthest reach of any plastic zone so far [m]. */
  envelope: number;
  cycles: number;
  extrapolated: boolean;
}

/** Per-cycle quantities of one block cycle at crack size `a`. */
function cycleAt(
  setup: GrowthSetup,
  wheeler: WheelerSetup,
  fty: number,
  a: number,
  cycle: BlockCycle,
): { zone: number; rate: number; extrapolated: boolean } {
  const kmax = stressIntensityAt(setup.geometry, a, cycle.sMax);
  const dK = stressIntensityAt(setup.geometry, a, cycle.sMax - cycle.sMin);
  const found = growthRate(setup.model, dK, cycle.sMin / cycle.sMax);
  return { zone: plasticZoneSize(kmax, fty, wheeler.alpha), rate: found.rate, extrapolated: found.extrapolated };
}

/** Largest a - state.a [m] one substep may take: da/a <= maxDaOverA and, inside an overload zone, a fraction of the remaining zone distance. */
function stepLimit(setup: GrowthSetup, wheeler: WheelerSetup, state: State, retarded: boolean): number {
  const byA = setup.maxDaOverA * state.a;
  return retarded
    ? Math.min(byA, (STEP_FRACTION_OF_ZONE * setup.maxDaOverA * (state.envelope - state.a)) / Math.max(1, wheeler.exponent))
    : byA;
}

/**
 * Life of a through crack from `aStart` with Wheeler retardation, applying the block cycles in their stored order.
 * @invariant first cycle sets the envelope (no retardation); constant amplitude gives Cp = 1 (equals the non-retarded block integral to the step tolerance); an overload at size a_ol gives Cp = (r_p,i / (a_ol + r_p,ol - a)) ^ m until a + r_p,i reaches a_ol + r_p,ol
 */
export function wheelerLife(
  setup: GrowthSetup,
  wheeler: WheelerSetup,
  fty: number,
  aStart: number,
  samples: number,
  stop: GrowthStop,
): GrowthLife {
  const sigmaPeak = setup.sigmaPeak;
  const kmaxAt = (a: number): number => stressIntensityAt(setup.geometry, a, sigmaPeak);
  const cyclesPerBlock = setup.cyclesPerBlock;
  const count = Math.max(2, Math.floor(samples));
  const ratio = stop.a / aStart;
  const state: State = { a: aStart, envelope: aStart, cycles: 0, extrapolated: false };
  const curve: CurvePoint[] = [{ N: 0, aM: aStart, KmaxMPaSqrtM: kmaxAt(aStart) }];
  let nextSample = 1;
  const record = (): void => {
    while (nextSample < count && state.a >= aStart * pow(ratio, nextSample / count)) {
      curve.push({ N: state.cycles, aM: state.a, KmaxMPaSqrtM: kmaxAt(state.a) });
      nextSample += 1;
    }
  };
  const finish = (reason: GrowthLife['stopReason'], a: number, cycles: number): GrowthLife => {
    curve.push({ N: cycles, aM: a, KmaxMPaSqrtM: kmaxAt(a) });
    return {
      lifeBlocks: cycles / cyclesPerBlock,
      lifeCycles: cycles,
      aFinalM: a,
      stopReason: reason,
      curve,
      extrapolated: state.extrapolated,
    };
  };
  let previousFactors: number[] | null = null;
  for (;;) {
    const aPassStart = state.a;
    const envelopePassStart = state.envelope;
    const factors: number[] = [];
    for (const cycle of setup.block) {
      let remaining = cycle.count;
      let lastFactor = 1;
      while (remaining > 0) {
        const now = cycleAt(setup, wheeler, fty, state.a, cycle);
        state.extrapolated ||= now.extrapolated;
        const factor = state.a + now.zone < state.envelope ? wheelerFactor(now.zone, state.envelope - state.a, wheeler.exponent) : 1;
        lastFactor = factor;
        const rate = factor * now.rate;
        const limit = stepLimit(setup, wheeler, state, factor < 1);
        const dn = rate > 0 ? Math.min(remaining, limit / rate) : remaining;
        const da = rate * dn;
        const toStop = state.a + da >= stop.a ? (stop.a - state.a) / da : Number.POSITIVE_INFINITY;
        const toRunout = state.cycles + dn >= RUNOUT_CYCLES ? (RUNOUT_CYCLES - state.cycles) / dn : Number.POSITIVE_INFINITY;
        const fraction = Math.min(1, toStop, toRunout);
        if (fraction < 1) {
          if (toRunout < toStop) return finish('runout', state.a + da * fraction, RUNOUT_CYCLES);
          return finish(stop.reason, stop.a, state.cycles + dn * fraction);
        }
        state.cycles += dn;
        state.a += da;
        remaining -= dn;
        const reach = state.a + cycleAt(setup, wheeler, fty, state.a, cycle).zone;
        if (reach > state.envelope) state.envelope = reach;
        record();
      }
      factors.push(lastFactor);
    }
    const growth = state.a - aPassStart;
    if (!(growth > 0))
      return { ...finish('arrest', state.a, state.cycles), lifeBlocks: Number.POSITIVE_INFINITY, lifeCycles: Number.POSITIVE_INFINITY };
    const earlier: readonly number[] | null = previousFactors;
    const settled =
      earlier !== null && factors.every((factor, index) => Math.abs(factor - (earlier[index] ?? Number.NaN)) <= 1e-3 * factor);
    previousFactors = factors;
    if (!settled) continue;
    const retarded = factors.some((factor) => factor < 1);
    const bound = Math.min(
      stepLimit(setup, wheeler, state, retarded),
      stop.a - state.a,
      ((RUNOUT_CYCLES - state.cycles) / cyclesPerBlock) * growth,
    );
    const extra = Math.floor(bound / growth) - 1;
    if (extra > 0) {
      state.a += extra * growth;
      state.cycles += extra * cyclesPerBlock;
      if (state.envelope > envelopePassStart) state.envelope += extra * growth;
    }
    record();
  }
}
