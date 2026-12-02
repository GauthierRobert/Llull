/**
 * The unilateral and stick / slip part of the dynamics: which end stops are engaged and which friction axes stick, found by an active-set
 * iteration on the multipliers of the same constraint solve the loops use.
 * - End stop (MuJoCo's direct soft limit): the row acts at acceleration level, so it also cancels the load on the joint (MuJoCo's impedance 0.9999
 *   leaves 1e-4 of the free acceleration; here 0) and the penetration is dynamic only, never a static m g / K. While the depth d is positive the row is held to d̈ = −K d − B ḋ (K, B per unit
 *   inertia); it stays engaged while its multiplier pushes out (λ ≥ 0), and drops out when it would pull.
 * - Dry friction level F: a joint slower than STICK_SPEED sticks (row q̈ = 0) while the force that holds it is within F; above F, or when
 *   it moves, it slips with the force −F · sign(velocity) (at rest: against the direction the joint would accelerate).
 */

import { maxOf } from '@lib/arrayExtrema';
import { elementAt } from '@lib/elementAt';
import type { FrictionAxis, Stop } from './elements';
import { at } from './linalg';

/** What the solve needs of the constraint operators (`Factor` of the dynamics). */
interface RowSolver {
  solve(v: readonly number[], target: readonly number[]): { qdd: number[]; lambda: number[]; dropped: readonly number[]; free: number[] };
}

/** The contact elements of the environment. */
interface ContactElements {
  readonly stops: readonly Stop[];
  readonly frictions: readonly FrictionAxis[];
}

/** Joint speed (rad/s or m/s) below which a friction axis can stick. */
const STICK_SPEED = 1e-10;
/** A dependent row is consistent when its residual acceleration is within this fraction of the accelerations in play (rounding, not a hold). */
const CONSISTENT = 1e-9;
/**
 * A stop stays engaged this far (SI: rad or m, absolute) outside its bound, so a joint resting on it stays engaged: the law d̈ = −K d − B ḋ settles at
 * d = 0 and rings down around it, and without the band every swing below the bound is a mode change (a chattering refusal after 0.4 s of rest on a stop).
 * Inside the band (d < 0) the row only holds a load: the approach damping is dropped (`stopTarget`), so a joint arriving at the bound meets no force before it.
 */
const STOP_MARGIN = 1e-6;

/** Acceleration the stop row holds at depth d and closing rate ḋ: −K d − B ḋ, with no damping while d < 0 and the joint is still closing. */
const stopTarget = (stop: Stop, d: number, rate: number): number =>
  -(stop.stiffness * d + stop.damping * (d > 0 ? rate : Math.min(rate, 0)));

export interface Mode {
  /** Per end stop: engaged. */
  readonly stops: readonly boolean[];
  /** Per friction axis: 0 = stuck, +1 / −1 = slipping toward +/− velocity. */
  readonly friction: readonly number[];
}

export const modeKey = (mode: Mode): string => `${mode.stops.map((on) => (on ? 1 : 0)).join('')}|${mode.friction.join(',')}`;

export interface ContactSolution {
  readonly qdd: number[];
  /** Multipliers of every row: the bilateral rows, then the engaged stops, then the stuck friction axes. */
  readonly lambda: number[];
  /** Jacobian rows added to the bilateral ones, in the order of `lambda`. */
  readonly extraRows: number[][];
  readonly mode: Mode;
  /** Per end stop: penetration d (≥ 0, 0 when the stop is not reached) and the push-out force of its row (0 when not engaged), N·m or N. */
  readonly stopDepth: number[];
  readonly stopForce: number[];
}

const unit = (n: number, index: number): number[] => Array.from({ length: n }, (_, k) => (k === index ? 1 : 0));
const dot = (row: readonly number[], v: ArrayLike<number>): number => row.reduce((sum, value, k) => sum + value * at(v, k), 0);

/**
 * Accelerations under the stops and friction at (q, qd): `levels` is the friction level of each axis of `env.frictions`, `free` is the generalised force without them (applied − bias), `baseTarget` the
 * acceleration targets of the bilateral rows, `factorOf` the constraint operators for the extra rows.
 */
export function solveContacts(
  env: ContactElements,
  n: number,
  q: ArrayLike<number>,
  qd: ArrayLike<number>,
  free: readonly number[],
  baseTarget: readonly number[],
  factorOf: (extra: readonly (readonly number[])[]) => RowSolver,
  levels: ArrayLike<number>,
): ContactSolution {
  const depth = env.stops.map((stop) => dot(stop.row, q) - stop.limit);
  const rate = env.stops.map((stop) => dot(stop.row, qd));
  const engaged = depth.map((d) => d + STOP_MARGIN > 0);
  const friction = env.frictions.map((axis) => {
    const speed = at(qd, axis.coordinate);
    return Math.abs(speed) > STICK_SPEED ? Math.sign(speed) : 0;
  });
  const limit = 4 * (env.stops.length + env.frictions.length) + 4;
  const readded = new Set<number>();
  let last: ContactSolution | null = null;
  for (let pass = 0; pass < limit; pass++) {
    const extraRows: number[][] = [];
    const target = [...baseTarget];
    const stopRow = new Map<number, number>();
    env.stops.forEach((stop, i) => {
      if (!engaged[i]) return;
      stopRow.set(i, extraRows.length);
      extraRows.push(stop.row.slice());
      target.push(stopTarget(stop, at(depth, i), at(rate, i)));
    });
    const frictionRow = new Map<number, number>();
    const load = free.slice();
    env.frictions.forEach((axis, i) => {
      const state = at(friction, i);
      if (state === 0) {
        frictionRow.set(i, extraRows.length);
        extraRows.push(unit(n, axis.coordinate));
        target.push(0);
      } else load[axis.coordinate] = at(load, axis.coordinate) - at(levels, i) * state;
    });
    const { qdd, lambda, dropped, free: unconstrained } = factorOf(extraRows).solve(load, target);
    const scale = maxOf([...qdd, ...unconstrained, ...target].map(Math.abs));
    const tolerance = CONSISTENT * scale;
    const offset = baseTarget.length;
    let changed = false;
    for (const [i, row] of stopRow) {
      if (at(lambda, offset + row) < 0) {
        engaged[i] = false;
        changed = true;
      }
    }
    for (const [i, row] of frictionRow) {
      const hold = at(lambda, offset + row);
      const axis = elementAt(env.frictions, i);
      const drift = at(qdd, axis.coordinate);
      // a stick row the solve dropped as dependent (an engaged stop or a stuck partner owns the coordinate) holds only if it is consistent
      if (dropped.includes(baseTarget.length + row) && Math.abs(drift) > tolerance) {
        friction[i] = Math.sign(drift);
        changed = true;
      } else if (Math.abs(hold) > at(levels, i)) {
        friction[i] = Math.sign(hold);
        changed = true;
      }
    }
    if (!changed) {
      // complementarity: a stop that dropped out must not be pushed deeper than its law asks; re-engage it once if it is
      env.stops.forEach((stop, i) => {
        if (engaged[i] || at(depth, i) + STOP_MARGIN <= 0 || readded.has(i)) return;
        const reference = stopTarget(stop, at(depth, i), at(rate, i));
        if (dot(stop.row, qdd) > reference + tolerance) {
          engaged[i] = true;
          readded.add(i);
          changed = true;
        }
      });
    }
    last = {
      qdd,
      lambda,
      extraRows,
      mode: { stops: engaged.slice(), friction: friction.slice() },
      stopDepth: depth.map((d) => Math.max(0, d)),
      stopForce: env.stops.map((_, i) => (stopRow.has(i) ? at(lambda, offset + (stopRow.get(i) ?? 0)) : 0)),
    };
    if (!changed) break;
  }
  if (last === null) throw new Error('unreachable: the active-set loop runs at least once');
  return last;
}
