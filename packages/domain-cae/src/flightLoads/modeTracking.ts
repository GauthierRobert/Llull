/** Mode tracking of a spin sweep (14 FLL-D27): pair the modes of adjacent speeds by Modal Assurance Criterion, so a Campbell line follows a mode shape, not a sorted position. */

type Matrix = readonly (readonly number[])[];

/**
 * llull default, not an engineering value (AF-31, reported in data.sweep.tracking): a pairing whose MAC is below this is ambiguous. MAC 1 is the same shape, 0 an orthogonal one; 0.8 means
 * the paired shape keeps 80 % of the squared correlation, so a competing mode of an orthogonal set holds at most about 20 %. Veering / mixing modes (MAC about 0.5 each) and repeated
 * (degenerate) modes fall below it.
 */
export const MAC_MIN = 0.8;

export interface ModeTracking {
  /** `position[line][step]`: index (solver order, 0-based) at step `step` of the mode that is line `line` (its index in the unspun table). */
  readonly position: readonly (readonly number[])[];
  /** `mac[line][segment]`: MAC of the pairing the line took between step `segment` and `segment + 1`. */
  readonly mac: readonly (readonly number[])[];
  /** `competitor[line][segment]`: the largest MAC of any OTHER mode with the paired shapes (same row or column as the assigned entry): a value at or above `macMin` means two shapes are indistinguishable (repeated modes, or equal on the sampled nodes). */
  readonly competitor: readonly (readonly number[])[];
  /** `shapeless[line]`: the line passes through a mode without usable nodal translation (beam torsion) at some step, so its pairing is not trackable. */
  readonly shapeless: readonly boolean[];
  /** Spun modes no unspun line pairs with, followed forward from the first spun speed (FLL-D39): the entered modes, one per spun mode beyond the lines, in solver order. */
  readonly untracked: readonly UntrackedPath[];
}

/** A spun mode with no unspun identity, followed from step 1 (the first spun speed) with the same assignments as the lines. Arrays start at step 1: entry `k` is step `k + 1`, `mac[k]` / `competitor[k]` the segment from step `k + 1`. */
export interface UntrackedPath {
  /** `position[k]`: solver index of the mode at step `k + 1`. */
  readonly position: readonly number[];
  readonly mac: readonly number[];
  readonly competitor: readonly number[];
  /** Largest MAC of this mode (at step 1) with any unspun mode: at or above `macMin` the mode may be the continuation of a line, so its entry is ambiguous. */
  readonly entryCompetitor: number;
  readonly shapeless: boolean;
}

const at = (values: readonly number[], index: number): number => values[index] ?? Number.NaN;

/**
 * Assignment of columns to rows that maximizes the total of `matrix` (Hungarian algorithm with potentials, O(n^3)); `result[row]` = column. Square matrix.
 * @invariant a non-finite entry counts as MAC 0 (the loop would never end on NaN); maximal total MAC, not the greedy per-row maximum: a mode that is the best match of two others goes to the one it matches better overall
 */
export function bestAssignment(matrix: Matrix): number[] {
  const size = matrix.length;
  const cost = (row: number, column: number): number => {
    const value = at(matrix[row - 1] ?? [], column - 1);
    return 1 - (Number.isFinite(value) ? value : 0);
  };
  const [rowPotential, columnPotential] = [new Array<number>(size + 1).fill(0), new Array<number>(size + 1).fill(0)];
  const owner = new Array<number>(size + 1).fill(0);
  const way = new Array<number>(size + 1).fill(0);
  for (let row = 1; row <= size; row += 1) {
    owner[0] = row;
    let column0 = 0;
    const minimum = new Array<number>(size + 1).fill(Infinity);
    const used = new Array<boolean>(size + 1).fill(false);
    do {
      used[column0] = true;
      const row0 = at(owner, column0);
      let delta = Infinity;
      let next = 0;
      for (let column = 1; column <= size; column += 1) {
        if (used[column] === true) continue;
        const reduced = cost(row0, column) - at(rowPotential, row0) - at(columnPotential, column);
        if (reduced < (minimum[column] ?? Infinity)) {
          minimum[column] = reduced;
          way[column] = column0;
        }
        if ((minimum[column] ?? Infinity) < delta) {
          delta = minimum[column] ?? Infinity;
          next = column;
        }
      }
      for (let column = 0; column <= size; column += 1) {
        if (used[column] === true) {
          const matched = at(owner, column);
          rowPotential[matched] = at(rowPotential, matched) + delta;
          columnPotential[column] = at(columnPotential, column) - delta;
        } else minimum[column] = at(minimum, column) - delta;
      }
      column0 = next;
    } while (at(owner, column0) !== 0);
    do {
      const previous = at(way, column0);
      owner[column0] = at(owner, previous);
      column0 = previous;
    } while (column0 !== 0);
  }
  const assignment = new Array<number>(size).fill(0);
  for (let column = 1; column <= size; column += 1) assignment[at(owner, column) - 1] = column - 1;
  return assignment;
}

/**
 * Follow every unspun mode through the sweep: between adjacent steps each mode takes the partner of the maximum-total-MAC assignment (`bestAssignment`).
 * @invariant a permutation per segment, so the tracked lines partition the solved frequencies at every speed; the near-perfect exchange (A 20 -> 58 Hz, B 60 -> 22 Hz: sorted tables [20, 60] -> [22, 58], MAC [[0, 1], [1, 0]]) gives A and B crossing positions
 * @invariant extraction margin (FLL-D38): the first matrix is unspun (n modes) x spun (m >= n), the others m x m; the first is padded with zero rows to m x m, so the n lines are the unspun modes and each takes its best partner among the m spun modes (a line may end on a mode above the n-th, the one that entered the set); the m - n unpaired spun modes are dropped after the pairing (mode n+1 entering the set no longer makes the highest line ambiguous)
 * @invariant the spun modes no line takes (the m - n unpaired ones) are followed forward from step 1 as `untracked` paths (FLL-D39); the assignments are permutations, so a path never meets a line
 * @failure no matrices, a first matrix with more rows than columns, or sizes that do not chain -> text
 */
export function trackModes(matrices: readonly Matrix[], shapeless: readonly (readonly number[])[] = []): ModeTracking | string {
  const lines = matrices[0]?.length;
  const spun = matrices[0]?.[0]?.length;
  if (lines === undefined || lines === 0 || spun === undefined) return 'the stored MAC matrices are empty';
  const chained = matrices.every(
    (matrix, index) => matrix.length === (index === 0 ? lines : spun) && matrix.every((row) => row.length === spun),
  );
  if (!chained || spun < lines)
    return `the stored MAC matrices are not ${lines} x ${spun} followed by ${spun} x ${spun} (a step solved another number of modes)`;
  const size = spun;
  const square = (matrix: Matrix): Matrix => [
    ...matrix,
    ...Array.from({ length: size - matrix.length }, () => new Array<number>(size).fill(0)),
  ];
  const assignments = matrices.map((matrix) => bestAssignment(square(matrix)));
  const position = Array.from({ length: lines }, (_, line) => {
    const path = [line];
    for (const assignment of assignments) path.push(at(assignment, at(path, path.length - 1)));
    return path;
  });
  const mac = position.map((path) => matrices.map((matrix, segment) => at(matrix[at(path, segment)] ?? [], at(path, segment + 1))));
  const competitor = position.map((path) =>
    matrices.map((matrix, segment) => competitorOf(matrix, at(path, segment), at(path, segment + 1))),
  );
  const taken = new Set(position.map((path) => at(path, 1)));
  const untracked = Array.from({ length: size }, (_, index) => index)
    .filter((index) => !taken.has(index))
    .map((start): UntrackedPath => {
      const path = [start];
      for (const assignment of assignments.slice(1)) path.push(at(assignment, at(path, path.length - 1)));
      const later = matrices.slice(1);
      return {
        position: path,
        mac: later.map((matrix, k) => at(matrix[at(path, k)] ?? [], at(path, k + 1))),
        competitor: later.map((matrix, k) => competitorOf(matrix, at(path, k), at(path, k + 1))),
        entryCompetitor: (matrices[0] ?? []).reduce((best, row) => Math.max(best, at(row, start)), 0),
        shapeless: path.some((index, k) => shapeless[k + 1]?.includes(index) === true),
      };
    });
  return {
    position,
    mac,
    competitor,
    shapeless: position.map((path) => path.some((index, step) => shapeless[step]?.includes(index) === true)),
    untracked,
  };
}

/** Largest MAC of any entry other than (row, column) in that row or column of the matrix. */
function competitorOf(matrix: Matrix, row: number, column: number): number {
  const others = [
    ...(matrix[row] ?? []).filter((_value, index) => index !== column),
    ...matrix.filter((_line, index) => index !== row).map((line) => at(line, column)),
  ];
  return others.reduce((best, value) => (value > best ? value : best), 0);
}

/** Whether the pairing of `line` on `segment` is ambiguous: its MAC is below `macMin` (or not a number), or another mode has a MAC of at least `macMin` with the same shapes. */
export function pairingAmbiguous(tracking: ModeTracking, line: number, segment: number, macMin: number = MAC_MIN): boolean {
  return !(at(tracking.mac[line] ?? [], segment) >= macMin) || (tracking.competitor[line]?.[segment] ?? 0) >= macMin;
}

/** Index of the first segment on which `line` has an ambiguous pairing, or -1 when every segment is unambiguous. */
export function firstAmbiguousSegment(tracking: ModeTracking, line: number, macMin: number = MAC_MIN): number {
  return (tracking.mac[line] ?? []).findIndex((_value, segment) => pairingAmbiguous(tracking, line, segment, macMin));
}

/** Whether any line is ambiguous on segment `segment`. */
export function segmentAmbiguous(tracking: ModeTracking, segment: number, macMin: number = MAC_MIN): boolean {
  return tracking.mac.some((_macs, line) => pairingAmbiguous(tracking, line, segment, macMin));
}
