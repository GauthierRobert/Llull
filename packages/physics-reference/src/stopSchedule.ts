/**
 * Per-step inertia of the end stops (`limits[].inertiaMode === 'per_step'`): at the start of a step the constrained inertia of the stopped coordinate,
 * I = 1 / (e Mc⁻¹ eᵀ), replaces the start-pose value in the acceleration-level law (K / I, B0 / sqrt(I0 I)); I is floored at `100 K dt²` so that
 * the explicit step keeps wn · dt <= 0.1 whatever the configuration (`DRV_STEP_TOO_COARSE` is checked on the locked inertia, which is the larger one).
 * A stop out of reach of the step keeps its start-pose values (it cannot engage, so they are never used); a measurement that fails (zero response: the
 * bilateral rows lock the coordinate) keeps them too.
 */

import { type Environment, factorize } from './dynamics';
import type { Stop } from './elements';
import { at } from './linalg';

/** A stop is in reach of a span when it could be within this distance (rad or m) of engaging at its end; also the margin of the reach test. */
const REACH_BAND = 1e-3;
export interface StopInertiaStats {
  steps: number;
  clampedSteps: number;
  minInertia: number;
  maxInertia: number;
  maxOmegaDt: number;
}

const dot = (row: readonly number[], v: ArrayLike<number>): number => row.reduce((sum, value, k) => sum + value * at(v, k), 0);

/** True when some per-step stop could engage within `span` seconds of the state (q, qd, qdd): depth + |ḋ| span + |d̈| span² + band > 0. */
export function stopsInReach(
  stops: readonly Stop[],
  q: ArrayLike<number>,
  qd: ArrayLike<number>,
  qdd: ArrayLike<number>,
  span: number,
): boolean {
  return stops.some(
    (stop) =>
      stop.perStep !== undefined &&
      dot(stop.row, q) - stop.limit + Math.abs(dot(stop.row, qd)) * span + Math.abs(dot(stop.row, qdd)) * span * span + REACH_BAND > 0,
  );
}

/**
 * The stops with the measured inertia applied; `inverseOf(row)` is Mc⁻¹ row (the constrained inverse mass matrix of the state). Statistics per joint are
 * added to `stats` (one entry per joint, both of its stops share the coordinate).
 */
export function measuredStops(
  stops: readonly Stop[],
  inverseOf: (row: readonly number[]) => ArrayLike<number>,
  timestep: number,
  stats: Record<string, StopInertiaStats>,
): Stop[] {
  const seen = new Set<string>();
  return stops.map((stop) => {
    if (stop.perStep === undefined) return stop;
    const inverse = dot(stop.row, inverseOf(stop.row));
    if (!(inverse > 0) || !Number.isFinite(inverse)) return stop;
    const floor = 100 * stop.perStep.stiffness * timestep * timestep;
    const inertia = Math.max(1 / inverse, floor);
    const entry = (stats[stop.joint] ??= { steps: 0, clampedSteps: 0, minInertia: Number.POSITIVE_INFINITY, maxInertia: 0, maxOmegaDt: 0 });
    if (!seen.has(stop.joint)) {
      seen.add(stop.joint);
      entry.steps += 1;
      if (inertia > 1 / inverse) entry.clampedSteps += 1;
      entry.minInertia = Math.min(entry.minInertia, inertia);
      entry.maxInertia = Math.max(entry.maxInertia, inertia);
      entry.maxOmegaDt = Math.max(entry.maxOmegaDt, Math.sqrt(stop.perStep.stiffness / inertia) * timestep);
    }
    return {
      ...stop,
      stiffness: stop.perStep.stiffness / inertia,
      damping: stop.perStep.damping / Math.sqrt(stop.perStep.inertia * inertia),
    };
  });
}

/** `measuredStops` on the constrained inverse mass matrix of `env` at `q`. */
export const scheduledStops = (
  env: Environment,
  q: ArrayLike<number>,
  timestep: number,
  stats: Record<string, StopInertiaStats>,
): Stop[] => {
  const factor = factorize(env, q);
  return measuredStops(env.stops, (row) => factor.inverse(row), timestep, stats);
};
