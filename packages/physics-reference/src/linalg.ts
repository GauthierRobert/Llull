/** Small dense linear algebra of the reference engine (3-vector and 3x3 products are `@lib/vec3` / `@lib/axisRotation`, the mass-matrix Cholesky is `@lib/denseLinalg`): 3x3 transpose and rotations, Cholesky solve, rank-revealing solve of the constraint Schur complement. */

import { elementAt } from '@lib/elementAt';
import { hypotOf } from '@lib/hypotOf';

export type V3 = readonly [number, number, number];
/** Row-major 3x3. */
export type M3 = readonly [number, number, number, number, number, number, number, number, number];

export const ZERO3: V3 = [0, 0, 0];
export const IDENTITY3: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Element `i` of a numeric array (0 outside: callers index only inside). */
export const at = (values: ArrayLike<number>, index: number): number => elementAt(values, index);

export const transpose3 = (m: M3): M3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Rotation by `angle` about the unit `axis` (Rodrigues). */
export function rotation(axis: V3, angle: number): M3 {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  return [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
}

/** Unit quaternion [w, x, y, z] of a rotation matrix, w >= 0. */
export function quaternionOf(m: M3): [number, number, number, number] {
  const trace = m[0] + m[4] + m[8];
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    q = [0.25 * s, (m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s];
  } else if (m[0] >= m[4] && m[0] >= m[8]) {
    const s = 2 * Math.sqrt(1 + m[0] - m[4] - m[8]);
    q = [(m[7] - m[5]) / s, 0.25 * s, (m[1] + m[3]) / s, (m[2] + m[6]) / s];
  } else if (m[4] >= m[8]) {
    const s = 2 * Math.sqrt(1 + m[4] - m[0] - m[8]);
    q = [(m[2] - m[6]) / s, (m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m[8] - m[0] - m[4]);
    q = [(m[3] - m[1]) / s, (m[2] + m[6]) / s, (m[5] + m[7]) / s, 0.25 * s];
  }
  return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/** Solves L Lᵀ x = b. */
export function choleskySolve(l: readonly (readonly number[])[], b: readonly number[]): number[] {
  const n = l.length;
  const y = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let sum = at(b, i);
    for (let k = 0; k < i; k++) sum -= at(elementAt(l, i), k) * at(y, k);
    y[i] = sum / at(elementAt(l, i), i);
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = at(y, i);
    for (let k = i + 1; k < n; k++) sum -= at(elementAt(l, k), i) * at(x, k);
    x[i] = sum / at(elementAt(l, i), i);
  }
  return x;
}

/** A pivot below this fraction of its own row's original diagonal counts as dependent on the rows already taken (independent of the row scale). */
const RANK_TOLERANCE = 1e-11;

/**
 * Pseudo-solver of a symmetric positive semi-definite matrix (the constraint Schur complement G M⁻¹ Gᵀ): pivoted Cholesky that stops at the first
 * pivot below RANK_TOLERANCE times its own original diagonal, so dependent rows (a planar loop written in 3D) get multiplier 0 and consistent
 * right-hand sides are still solved exactly. `dropped` lists the dependent rows.
 */
export function semiDefiniteSolver(
  s: readonly (readonly number[])[],
): ((b: readonly number[]) => number[]) & { readonly dropped: readonly number[] } {
  const n = s.length;
  const work = s.map((row) => row.slice());
  const lower: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const order = Array.from({ length: n }, (_, i) => i);
  const diagonal = work.map((row, i) => at(row, i));
  // remaining diagonal of the row at position i relative to that row's own original diagonal
  const relative = (i: number): number => {
    const own = at(diagonal, at(order, i));
    return own > 0 ? at(elementAt(work, i), i) / own : 0;
  };
  let rank = 0;
  for (let k = 0; k < n; k++) {
    let pivot = k;
    for (let i = k + 1; i < n; i++) if (relative(i) > relative(pivot)) pivot = i;
    if (!(relative(pivot) > RANK_TOLERANCE)) break;
    if (pivot !== k) {
      [order[k], order[pivot]] = [at(order, pivot), at(order, k)];
      [work[k], work[pivot]] = [elementAt(work, pivot), elementAt(work, k)];
      for (const row of work) [row[k], row[pivot]] = [at(row, pivot), at(row, k)];
      [lower[k], lower[pivot]] = [elementAt(lower, pivot), elementAt(lower, k)];
    }
    const root = Math.sqrt(at(elementAt(work, k), k));
    elementAt(lower, k)[k] = root;
    for (let i = k + 1; i < n; i++) elementAt(lower, i)[k] = at(elementAt(work, i), k) / root;
    for (let i = k + 1; i < n; i++)
      for (let j = k + 1; j < n; j++)
        elementAt(work, i)[j] = at(elementAt(work, i), j) - at(elementAt(lower, i), k) * at(elementAt(lower, j), k);
    rank = k + 1;
  }
  const solve = (b: readonly number[]): number[] => {
    const y = new Array<number>(rank).fill(0);
    for (let i = 0; i < rank; i++) {
      let sum = at(b, at(order, i));
      for (let k = 0; k < i; k++) sum -= at(elementAt(lower, i), k) * at(y, k);
      y[i] = sum / at(elementAt(lower, i), i);
    }
    const x = new Array<number>(rank).fill(0);
    for (let i = rank - 1; i >= 0; i--) {
      let sum = at(y, i);
      for (let k = i + 1; k < rank; k++) sum -= at(elementAt(lower, k), i) * at(x, k);
      x[i] = sum / at(elementAt(lower, i), i);
    }
    const out = new Array<number>(n).fill(0);
    for (let i = 0; i < rank; i++) out[at(order, i)] = at(x, i);
    return out;
  };
  return Object.assign(solve, { dropped: order.slice(rank) });
}

/** A column is dependent on the ones already taken below this fraction of the largest column norm. */
const COLUMN_TOLERANCE = 1e-6;

/**
 * Projection of `vector` onto the span of the columns of `rows` (rows = equations, columns = coordinates; pivoted Gram-Schmidt): the
 * minimum-norm multiplier with the same generalised force Gᵀλ, so a redundant row (a planar loop written in 3D) reports no force.
 */
export function projectOntoColumns(rows: readonly (readonly number[])[], vector: readonly number[]): number[] {
  const length = rows.length;
  const columns: number[][] = Array.from({ length: rows.length === 0 ? 0 : elementAt(rows, 0).length }, (_, j) =>
    rows.map((row) => at(row, j)),
  );
  const result = new Array<number>(length).fill(0);
  let largest = 0;
  for (;;) {
    let best = -1;
    let bestNorm = 0;
    columns.forEach((column, index) => {
      const norm = hypotOf(column);
      if (norm > bestNorm) [best, bestNorm] = [index, norm];
    });
    largest = Math.max(largest, bestNorm);
    if (best < 0 || bestNorm <= COLUMN_TOLERANCE * largest) return result;
    const unit = elementAt(columns, best).map((value) => value / bestNorm);
    const along = unit.reduce((sum, value, k) => sum + value * at(vector, k), 0);
    unit.forEach((value, k) => {
      result[k] = at(result, k) + along * value;
    });
    for (const column of columns) {
      const shared = unit.reduce((sum, value, k) => sum + value * at(column, k), 0);
      unit.forEach((value, k) => {
        column[k] = at(column, k) - shared * value;
      });
    }
  }
}
