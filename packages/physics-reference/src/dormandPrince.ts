/** Dormand-Prince 5(4) with step-size control: the integrator of the reference engine. */

import { elementAt } from '@lib/elementAt';
import { SimulationDivergedError } from '@core/dynamics/physicsEngine';
import { pow } from '@lib/pow';
import { at } from './linalg';

export type Derivative = (t: number, y: readonly number[]) => number[];

export interface IntegratorOptions {
  readonly rtol: number;
  readonly atol: number;
  readonly maxSubsteps: number;
  /** Called with every accepted state (the loop projection); may modify it. */
  readonly afterStep?: (y: number[]) => void;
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

/**
 * Advances `y` in place from t0 to t1; returns the step size to start the next interval with.
 * @throws SimulationDivergedError when the state stops being finite or the step collapses
 */
export function integrate(f: Derivative, y: number[], t0: number, t1: number, h0: number, options: IntegratorOptions): number {
  let t = t0;
  let trial = h0;
  const solution = elementAt(A, 6);
  for (let count = 0; t < t1 - 1e-15 * Math.max(1, Math.abs(t1)); count++) {
    if (count > options.maxSubsteps) throw new SimulationDivergedError(t);
    const h = Math.min(trial, t1 - t);
    const k: number[][] = [];
    for (let stage = 0; stage < 7; stage++) {
      const coefficients = elementAt(A, stage);
      const stageState = y.map((value, i) => value + h * coefficients.reduce((sum, a, j) => sum + a * at(elementAt(k, j), i), 0));
      if (!stageState.every(Number.isFinite)) throw new SimulationDivergedError(t);
      k.push(f(t + h * at(C, stage), stageState));
    }
    const next = y.map((value, i) => value + h * solution.reduce((sum, a, j) => sum + a * at(elementAt(k, j), i), 0));
    let error = 0;
    for (let i = 0; i < y.length; i++) {
      const estimate = h * E.reduce((sum, e, stage) => sum + e * at(elementAt(k, stage), i), 0);
      error = Math.max(error, Math.abs(estimate) / (options.atol + options.rtol * Math.max(Math.abs(at(y, i)), Math.abs(at(next, i)))));
    }
    if (!Number.isFinite(error)) throw new SimulationDivergedError(t);
    const factor = Math.min(5, Math.max(0.2, 0.9 * pow(Math.max(error, 1e-10), -0.2)));
    if (error <= 1) {
      options.afterStep?.(next);
      for (let i = 0; i < y.length; i++) y[i] = at(next, i);
      t += h;
      if (h === trial) trial = h * factor;
    } else {
      trial = h * Math.min(1, factor);
      if (trial < 1e-14) throw new SimulationDivergedError(t);
    }
  }
  return trial;
}
