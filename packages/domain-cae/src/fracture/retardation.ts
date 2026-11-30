/** Wheeler and Willenborg load-sequence retardation (PHY-08 TR-FRC-33): cycle-by-cycle growth of a through crack under a variable-amplitude block. */

import { growthRate } from './growthLaws';
import { RUNOUT_CYCLES, type CurvePoint, type GrowthLife, type GrowthStop } from './growthTypes';
import { stressIntensityAt } from './kSolutions';
import type { BlockCycle, GrowthSetup, WheelerSetup, WillenborgSetup } from './setup';
import type { RateModel } from './growthLaws';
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

/** The retardation model of a run: Wheeler (exponent) or Willenborg (optional shut-off ratio), both with the plastic-zone constant alpha. */
export type RetardationRule = ({ readonly kind: 'wheeler' } & WheelerSetup) | ({ readonly kind: 'willenborg' } & WillenborgSetup);

/** Growth-law threshold DeltaK_th [MPa sqrt(m)] used by the generalized-Willenborg phi (0 for laws without one). */
const thresholdOf = (model: RateModel): number => (model.kind === 'paris' || model.kind === 'nasgro' ? model.dKth : 0);

interface State {
  a: number;
  /** a_ol + r_p,ol: the farthest reach of any plastic zone so far [m]. */
  envelope: number;
  /** Size, Kmax [MPa sqrt(m)] and plastic-zone size [m] of the cycle that set the envelope (Willenborg). */
  aOl: number;
  kOl: number;
  zOl: number;
  cycles: number;
  extrapolated: boolean;
}

/** Per-cycle quantities of one block cycle at crack size `a`. */
function cycleAt(setup: GrowthSetup, alpha: number, fty: number, a: number, cycle: BlockCycle): Now {
  const kmax = stressIntensityAt(setup.geometry, a, cycle.sMax);
  const kmin = stressIntensityAt(setup.geometry, a, cycle.sMin);
  const dK = stressIntensityAt(setup.geometry, a, cycle.sMax - cycle.sMin);
  const found = growthRate(setup.model, dK, cycle.sMin / cycle.sMax);
  return { zone: plasticZoneSize(kmax, fty, alpha), rate: found.rate, extrapolated: found.extrapolated, kmax, kmin };
}

interface Now {
  zone: number;
  rate: number;
  extrapolated: boolean;
  kmax: number;
  kmin: number;
}

/**
 * Willenborg rate factor: K_req = K_ol sqrt((a_ol + Z_ol - a) / Z_ol), K_red = phi (K_req - Kmax)+, Kmax,eff = Kmax - K_red, Kmin,eff = max(Kmin - K_red, 0); factor = rate(Kmax,eff - Kmin,eff, R_eff) / rate(DeltaK, R).
 * @invariant phi = 1 (plain) or (1 - DeltaK_th / Kmax) / (R_so - 1) (generalized, R_so = shut-off overload ratio); Kmax,eff <= 0 stops growth (factor 0); 0 <= factor
 */
function willenborgFactor(setup: GrowthSetup, rule: WillenborgSetup, state: State, now: Now): { factor: number; extrapolated: boolean } {
  const required = state.kOl * Math.sqrt((state.envelope - state.a) / state.zOl);
  const phi = rule.shutOffRatio === null ? 1 : Math.max(0, (1 - thresholdOf(setup.model) / now.kmax) / (rule.shutOffRatio - 1));
  const reduction = Math.max(0, phi * (required - now.kmax));
  const kmaxEff = now.kmax - reduction;
  if (!(kmaxEff > 0)) return { factor: 0, extrapolated: false };
  const kminEff = Math.max(now.kmin - reduction, 0);
  const found = growthRate(setup.model, kmaxEff - kminEff, kminEff / kmaxEff);
  const factor = now.rate > 0 && Number.isFinite(found.rate) && Number.isFinite(now.rate) ? found.rate / now.rate : 1;
  return { factor, extrapolated: found.extrapolated };
}

/** Largest a - state.a [m] one substep may take: da/a <= maxDaOverA and, inside an overload zone, a fraction of the remaining zone distance. */
function stepLimit(setup: GrowthSetup, rule: RetardationRule, state: State, retarded: boolean): number {
  const byA = setup.maxDaOverA * state.a;
  return retarded
    ? Math.min(
        byA,
        (STEP_FRACTION_OF_ZONE * setup.maxDaOverA * (state.envelope - state.a)) / Math.max(1, rule.kind === 'wheeler' ? rule.exponent : 1),
      )
    : byA;
}

/**
 * Life of a through crack from `aStart` with Wheeler or Willenborg retardation, applying the block cycles in their stored order.
 * @invariant first cycle sets the envelope (no retardation); constant amplitude gives Cp = 1 (equals the non-retarded block integral to the step tolerance); an overload at size a_ol gives Cp = (r_p,i / (a_ol + r_p,ol - a)) ^ m until a + r_p,i reaches a_ol + r_p,ol (Wheeler) or the Willenborg effective-K factor over the same interval
 */
export function retardedLife(
  setup: GrowthSetup,
  rule: RetardationRule,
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
  const state: State = { a: aStart, envelope: aStart, aOl: aStart, kOl: 0, zOl: 0, cycles: 0, extrapolated: false };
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
        const now = cycleAt(setup, rule.alpha, fty, state.a, cycle);
        state.extrapolated ||= now.extrapolated;
        const inside = state.a + now.zone < state.envelope;
        let factor = 1;
        if (inside && rule.kind === 'wheeler') factor = wheelerFactor(now.zone, state.envelope - state.a, rule.exponent);
        else if (inside && rule.kind === 'willenborg') {
          const found = willenborgFactor(setup, rule, state, now);
          factor = found.factor;
          state.extrapolated ||= found.extrapolated;
        }
        lastFactor = factor;
        const rate = factor * now.rate;
        const limit = stepLimit(setup, rule, state, factor < 1);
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
        const after = cycleAt(setup, rule.alpha, fty, state.a, cycle);
        if (state.a + after.zone > state.envelope) {
          state.envelope = state.a + after.zone;
          state.aOl = state.a;
          state.kOl = after.kmax;
          state.zOl = after.zone;
        }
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
      stepLimit(setup, rule, state, retarded),
      stop.a - state.a,
      ((RUNOUT_CYCLES - state.cycles) / cyclesPerBlock) * growth,
    );
    const extra = Math.floor(bound / growth) - 1;
    if (extra > 0) {
      state.a += extra * growth;
      state.cycles += extra * cyclesPerBlock;
      if (state.envelope > envelopePassStart) {
        state.envelope += extra * growth;
        state.aOl += extra * growth;
      }
    }
    record();
  }
}
