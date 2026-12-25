/**
 * Mobility of a mechanism from its joint geometry: 6 · movable bodies minus the RANK of the joint constraints, so constraints that repeat one another
 * (the out-of-plane ones of a planar linkage) are not counted twice as the Gruebler-Kutzbach count does. A redundant mechanism is also moved a finite
 * step and counted again there: a linkage at a dead point (three pins in line) can have an instantaneous freedom at the drawn pose and still be a structure.
 */

import type { Vec3 } from '../model/types';
import { applyMat3, matFromAxisAngle, mulMat3, type Mat3 } from '../lib/axisRotation';
import { maxOf } from '../lib/arrayExtrema';
import { solveDense } from '../lib/denseLinalg';
import { elementAt } from '../lib/elementAt';
import { add3, dot3, len3, normalize3, scale3, sub3 } from '../lib/vec3';

/** What a joint lets body `b` do relative to body `a` about / along directions given at the drawn pose. A body id absent from `movable` is the ground. */
export interface MobilityJoint {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  readonly anchor: Vec3;
  readonly turns: 'none' | 'all' | Vec3;
  /** Orthogonal unit directions the anchor may slide along. */
  readonly slides: readonly Vec3[];
  /** The coordinate a coupling acts on. */
  readonly coordinate?: { readonly kind: 'turn' | 'slide'; readonly along: Vec3 };
}

/** coordinate(driven) = ratio · coordinate(driver); slides in document units, turns in radians. */
export interface MobilityCoupling {
  readonly driver: string;
  readonly driven: string;
  readonly ratio: number;
}

export interface MechanismMobility {
  /** 6 · movable − rank of the constraints. */
  readonly mobility: number;
  /** 6 · movable − number of constraints (Gruebler-Kutzbach). */
  readonly gruebler: number;
  /** Constraints that repeat others. */
  readonly redundant: number;
  /** False when the freedom was not confirmed by a finite step (a redundant mechanism of more than `MAX_STEPPED_BODIES` bodies). */
  readonly finite: boolean;
}

/** Central-difference step (rad, or share of the mechanism size) and the pivot, relative to the largest, below which a constraint repeats the others. */
const DIFFERENCE_STEP = 1e-5;
const RANK_TOLERANCE = 1e-6;
/** Finite step along a freedom (rad, or share of the size), the iterations that bring it back onto the constraints, and the closure they must reach. */
const FINITE_STEP = 1e-2;
const MAX_ITERATIONS = 40;
const CLOSURE = 1e-10;
/** Added to the diagonal of J Jᵀ, which repeated constraints make singular. */
const DAMPING = 1e-9;
const MAX_STEPPED_BODIES = 40;

interface Motion {
  readonly rotation: Mat3;
  readonly translation: Vec3;
}
const REST: Motion = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] };

const transposed = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Unit directions that complete `given` (orthonormal) to a basis of space. */
function complement(given: readonly Vec3[]): Vec3[] {
  const basis = [...given];
  for (const candidate of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as const) {
    if (basis.length === 3) break;
    let rest: Vec3 = candidate;
    for (const direction of basis) rest = sub3(rest, scale3(direction, dot3(rest, direction)));
    if (len3(rest) > 0.5) basis.push(normalize3(rest));
  }
  return basis.slice(given.length);
}

/** Rotation vector of a rotation matrix by less than a quarter turn. */
function rotationVector(m: Mat3): Vec3 {
  const s: Vec3 = [(m[7] - m[5]) / 2, (m[2] - m[6]) / 2, (m[3] - m[1]) / 2];
  const sine = len3(s);
  return sine < 1e-9 ? s : scale3(s, Math.asin(Math.min(1, sine)) / sine);
}

interface Compiled {
  readonly joint: MobilityJoint;
  readonly lockedTurns: readonly Vec3[];
  readonly lockedSlides: readonly Vec3[];
}

interface ConstraintSystem {
  readonly residual: (x: readonly number[]) => number[];
  readonly unknowns: number;
}

/** The constraint equations as a function of the body displacements x (rotation vector and translation per movable body, lengths over `size`). */
function constraintSystem(
  movable: readonly string[],
  joints: readonly MobilityJoint[],
  couplings: readonly MobilityCoupling[],
): ConstraintSystem {
  const index = new Map(movable.map((id, i) => [id, i]));
  const origin = joints[0]?.anchor ?? [0, 0, 0];
  const extent = maxOf(joints.map((joint) => len3(sub3(joint.anchor, origin))));
  const size = extent > 0 ? extent : 1;
  const compiled = joints.map(
    (joint): Compiled => ({
      joint: { ...joint, anchor: scale3(sub3(joint.anchor, origin), 1 / size) },
      lockedTurns: joint.turns === 'all' ? [] : complement(joint.turns === 'none' ? [] : [joint.turns]),
      lockedSlides: complement(joint.slides),
    }),
  );
  const motionOf = (id: string, x: readonly number[]): Motion => {
    const i = index.get(id);
    if (i === undefined) return REST;
    const at = (k: number): number => elementAt(x, 6 * i + k);
    const turn: Vec3 = [at(0), at(1), at(2)];
    const angle = len3(turn);
    return { rotation: angle === 0 ? REST.rotation : matFromAxisAngle(scale3(turn, 1 / angle), angle), translation: [at(3), at(4), at(5)] };
  };
  /** Turn and anchor displacement of b relative to a, in the axes of a at the drawn pose. */
  const relative = ({ a, b, anchor }: MobilityJoint, x: readonly number[]): { turn: Vec3; slide: Vec3 } => {
    const [ma, mb] = [motionOf(a, x), motionOf(b, x)];
    const back = transposed(ma.rotation);
    const moved = add3(applyMat3(mb.rotation, anchor), mb.translation);
    return { turn: rotationVector(mulMat3(back, mb.rotation)), slide: sub3(applyMat3(back, sub3(moved, ma.translation)), anchor) };
  };
  const coordinate = (id: string, x: readonly number[]): number | null => {
    const entry = compiled.find(({ joint }) => joint.id === id);
    if (entry?.joint.coordinate === undefined) return null;
    const { kind, along } = entry.joint.coordinate;
    const { turn, slide } = relative(entry.joint, x);
    return kind === 'turn' ? dot3(turn, along) : dot3(slide, along) * size;
  };
  const residual = (x: readonly number[]): number[] => [
    ...compiled.flatMap(({ joint, lockedTurns, lockedSlides }) => {
      if (!index.has(joint.a) && !index.has(joint.b)) return [];
      const { turn, slide } = relative(joint, x);
      return [...lockedTurns.map((axis) => dot3(turn, axis)), ...lockedSlides.map((axis) => dot3(slide, axis))];
    }),
    ...couplings.flatMap(({ driver, driven, ratio }) => {
      const [from, to] = [coordinate(driver, x), coordinate(driven, x)];
      // the row is scaled to unit length in (rad, size) coordinates
      if (from === null || to === null) return [];
      const unit = (id: string): number => (compiled.find(({ joint }) => joint.id === id)?.joint.coordinate?.kind === 'slide' ? size : 1);
      return [(to - ratio * from) / Math.hypot(unit(driven), ratio * unit(driver))];
    }),
  ];
  return { residual, unknowns: 6 * movable.length };
}

/** d residual / d x at `x`, one array per equation. */
function jacobian(residual: (x: readonly number[]) => number[], x: readonly number[]): number[][] {
  const columns = x.map((_, j) => {
    const moved = (sign: number): number[] => residual(x.map((value, k) => (k === j ? value + sign * DIFFERENCE_STEP : value)));
    const [up, down] = [moved(1), moved(-1)];
    return up.map((value, i) => (value - elementAt(down, i)) / (2 * DIFFERENCE_STEP));
  });
  return (columns[0] ?? []).map((_, i) => columns.map((column) => elementAt(column, i)));
}

const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((sum, value, i) => sum + value * elementAt(b, i), 0);

/** Orthonormal basis of the row space (row-pivoted Gram-Schmidt); its length is the rank. */
function rowBasis(rows: readonly number[][]): number[][] {
  let rest = rows.map((row) => [...row]);
  const basis: number[][] = [];
  let largest = 0;
  while (rest.length > 0) {
    const norms = rest.map((row) => Math.sqrt(dot(row, row)));
    const size = maxOf(norms);
    largest = Math.max(largest, size);
    if (!(size > RANK_TOLERANCE * largest)) break;
    const pivot = norms.indexOf(size);
    const direction = elementAt(rest, pivot).map((value) => value / size);
    basis.push(direction);
    rest = rest
      .filter((_, i) => i !== pivot)
      .map((row) => {
        const along = dot(row, direction);
        return row.map((value, k) => value - along * elementAt(direction, k));
      });
  }
  return basis;
}

/** A finite displacement along a freedom, brought back onto the constraints; null when the bodies return to where they were or the constraints do not close. */
function finiteStep(residual: (x: readonly number[]) => number[], basis: readonly number[][], unknowns: number): number[] | null {
  // any direction with a part along every freedom will do; irrational multiples avoid a symmetric one
  let direction = Array.from({ length: unknowns }, (_, i) => Math.sin(1 + 2.399963 * i));
  for (const row of basis) {
    const along = dot(direction, row);
    direction = direction.map((value, i) => value - along * elementAt(row, i));
  }
  const length = Math.sqrt(dot(direction, direction));
  let x = direction.map((value) => (value * FINITE_STEP) / length);
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const r = residual(x);
    if (maxOf(r.map(Math.abs)) < CLOSURE) return Math.sqrt(dot(x, x)) > FINITE_STEP / 4 ? x : null;
    const rows = jacobian(residual, x);
    // least-norm step: (J Jᵀ + λ) y = r, x -= Jᵀ y
    const normal = rows.map((a, i) => rows.map((b, j) => dot(a, b) + (i === j ? DAMPING : 0)));
    const y = solveDense(normal, r, 0);
    if (y === null) return null;
    x = x.map((value, k) => value - rows.reduce((sum, row, i) => sum + elementAt(row, k) * elementAt(y, i), 0));
  }
  return null;
}

/** Mobility of the `movable` bodies held by `joints` and `couplings` (between joints of the list; others are ignored). */
export function mechanismMobility(
  movable: readonly string[],
  joints: readonly MobilityJoint[],
  couplings: readonly MobilityCoupling[] = [],
): MechanismMobility {
  const { residual, unknowns } = constraintSystem(movable, joints, couplings);
  const rest = new Array<number>(unknowns).fill(0);
  const rows = jacobian(residual, rest);
  const basis = rowBasis(rows);
  const gruebler = unknowns - rows.length;
  const counted = { gruebler, redundant: rows.length - basis.length };
  const mobility = unknowns - basis.length;
  if (counted.redundant === 0 || mobility === 0) return { ...counted, mobility, finite: true };
  if (movable.length > MAX_STEPPED_BODIES) return { ...counted, mobility, finite: false };
  const x = finiteStep(residual, basis, unknowns);
  const moved = x === null ? 0 : unknowns - rowBasis(jacobian(residual, x)).length;
  return { ...counted, mobility: Math.min(mobility, moved), finite: true };
}
