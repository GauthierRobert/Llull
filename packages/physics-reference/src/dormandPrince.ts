/** Dormand-Prince 5(4) with step-size control: the integrator of the reference engine. */

import { elementAt } from '@lib/elementAt';
import { SimulationDivergedError } from '@core/dynamics/physicsEngine';
import { pow } from '@lib/pow';
import { at } from './linalg';
import { ReferenceRefusal } from './tree';

export type Derivative = (t: number, y: readonly number[]) => number[];

/** Work counted over a whole run (shared by every `integrate` call of it): a model that chatters or needs absurd steps is refused, not left running. */
export interface RunBudget {
  readonly maxEvents: number;
  readonly maxSubsteps: number;
  events: number;
  substeps: number;
}

export interface IntegratorOptions {
  /** Counters charged by every substep, bisection step and event; the first one over its cap refuses the run. */
  readonly budgets?: readonly RunBudget[];
  readonly rtol: number;
  readonly atol: number;
  readonly maxSubsteps: number;
  /** The first `controlled` components of `y` carry the step-size error control; the rest (energy accumulators) are integrated with the same stage weights but never reject or shrink a step. Default: all. */
  readonly controlled?: number;
  /** Called with every accepted state and its time (the loop projection, the friction latch); may modify it. */
  readonly afterStep?: (y: number[], t: number) => void;
  /**
   * Discrete mode of a state (engaged end stops, stuck / slipping friction axes). When the mode at the end of a step differs from the mode at its
   * start, the instant of the change is located by bisection and the step is split there, so no step integrates across a discontinuity.
   */
  readonly mode?: (t: number, y: readonly number[]) => string;
}

const C = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1];
const A: readonly (readonly number[])[] = [
  [],
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
const E = [71 / 57600, 0, -71 / 16695, 71 / 1920, -17253 / 339200, 22 / 525, -1 / 40];
/** Substeps one interval may take before the run counts as diverged. */
export const MAX_SUBSTEPS = 2_000_000;

interface Stepped {
  readonly next: number[];
  /** Scaled error norm of the step (≤ 1 = within tolerance). */
  readonly error: number;
}

/** One Dormand-Prince step of size `h` from (t, y). @throws SimulationDivergedError when a stage is not finite */
function rkStep(f: Derivative, t: number, y: readonly number[], h: number, options: IntegratorOptions): Stepped {
  const solution = elementAt(A, 6);
  const k: number[][] = [];
  for (let stage = 0; stage < 7; stage++) {
    const coefficients = elementAt(A, stage);
    const stageState = y.map((value, i) => value + h * coefficients.reduce((sum, a, j) => sum + a * at(elementAt(k, j), i), 0));
    if (!stageState.every(Number.isFinite)) throw new SimulationDivergedError(t);
    k.push(f(t + h * at(C, stage), stageState));
  }
  const next = y.map((value, i) => value + h * solution.reduce((sum, a, j) => sum + a * at(elementAt(k, j), i), 0));
  let error = 0;
  for (let i = 0; i < (options.controlled ?? y.length); i++) {
    const estimate = h * E.reduce((sum, e, stage) => sum + e * at(elementAt(k, stage), i), 0);
    error = Math.max(error, Math.abs(estimate) / (options.atol + options.rtol * Math.max(Math.abs(at(y, i)), Math.abs(at(next, i)))));
  }
  return { next, error };
}

/** Charges one unit of `kind` to every budget; the first one over its cap refuses the run, naming the time and the mode left. */
function spend(options: IntegratorOptions, kind: 'events' | 'substeps', t: number, mode: string): void {
  for (const budget of options.budgets ?? []) {
    budget[kind] += 1;
    if (budget[kind] <= (kind === 'events' ? budget.maxEvents : budget.maxSubsteps)) continue;
    throw new ReferenceRefusal(
      kind === 'events'
        ? `the run changes contact mode more than ${budget.maxEvents} times (t = ${t.toFixed(6)} s, from mode '${mode}'): chattering contact`
        : `the run needs more than ${budget.maxSubsteps} integration substeps (t = ${t.toFixed(6)} s): a stop or coupling too stiff for this model`,
    );
  }
}

/** Time resolution of an event: the step is split at the change of mode within this much (relative to the larger of 1 s and t). */
const EVENT_RESOLUTION = 1e-14;

/** Largest `lo` and smallest `hi` step sizes in (0, h] that bracket the change of mode within `resolution`. */
function bracketEvent(
  f: Derivative,
  t: number,
  y: readonly number[],
  h: number,
  current: string,
  resolution: number,
  options: IntegratorOptions & { readonly mode: NonNullable<IntegratorOptions['mode']> },
): { lo: number; hi: number } {
  let lo = 0;
  let hi = h;
  for (let iteration = 0; iteration < 200 && hi - lo > resolution; iteration++) {
    spend(options, 'substeps', t, current);
    const middle = 0.5 * (lo + hi);
    if (options.mode(t + middle, rkStep(f, t, y, middle, options).next) === current) lo = middle;
    else hi = middle;
  }
  return { lo, hi };
}

/**
 * Advances `y` in place from t0 to t1; returns the step size to start the next interval with.
 * @throws SimulationDivergedError when the state stops being finite or the step collapses
 */
export function integrate(f: Derivative, y: number[], t0: number, t1: number, h0: number, options: IntegratorOptions): number {
  let t = t0;
  let trial = h0;
  let current = options.mode?.(t, y);
  const accept = (next: number[], h: number): void => {
    options.afterStep?.(next, t + h);
    for (let i = 0; i < y.length; i++) y[i] = at(next, i);
    t += h;
  };
  for (let count = 0; t < t1 - 1e-15 * Math.max(1, Math.abs(t1)); count++) {
    if (count > options.maxSubsteps) throw new SimulationDivergedError(t);
    spend(options, 'substeps', t, '');
    const h = Math.min(trial, t1 - t);
    const { next, error } = rkStep(f, t, y, h, options);
    if (!Number.isFinite(error)) throw new SimulationDivergedError(t);
    if (!(error <= 1)) {
      trial = h * Math.min(1, Math.max(0.2, 0.9 * pow(Math.max(error, 1e-10), -0.2)));
      if (trial < 1e-14) throw new SimulationDivergedError(t);
      continue;
    }
    const ahead = options.mode?.(t + h, next);
    if (options.mode !== undefined && current !== undefined && ahead !== current) {
      spend(options, 'events', t, current);
      // the landing step below carries the error control; a crossing step is at most 3 resolutions long
      const resolution = EVENT_RESOLUTION * Math.max(1, Math.abs(t));
      const { lo, hi } = bracketEvent(f, t, y, h, current, resolution, { ...options, mode: options.mode });
      if (lo > 2 * resolution) {
        // land just before the change, with the error control of an ordinary step
        const landing = rkStep(f, t, y, lo, options);
        if (!(landing.error <= 1)) {
          trial = lo * 0.5;
          continue;
        }
        accept(landing.next, lo);
      } else {
        accept(rkStep(f, t, y, hi, options).next, hi);
        current = options.mode(t, y);
      }
      continue;
    }
    accept(next, h);
    if (h === trial) trial = h * Math.min(5, Math.max(0.2, 0.9 * pow(Math.max(error, 1e-10), -0.2)));
  }
  return trial;
}
