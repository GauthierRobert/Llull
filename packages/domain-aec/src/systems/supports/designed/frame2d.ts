/**
 * Planar rigid-jointed frame solver (S3P-HSP-02): direct stiffness method with Euler-Bernoulli beam-column elements (3 DOF per node: ux, uz, rotation), nodal loads,
 * dense Gaussian elimination with partial pivoting. Small frames only (a support has under 20 nodes). Units are the caller's (N, mm, MPa give N mm).
 * Validated against the closed forms of a simply supported beam (M = P L / 4, delta = P L3 / 48 E I), a cantilever (M = P L, delta = P L3 / 3 E I), a fixed-fixed beam (M = P L / 8,
 * delta = P L3 / 192 E I) and the hinged-base portal frame (slope-deflection, M_B = 3 P L2 / (8 (3 L + 2 h)) for equal EI).
 * @invariant pure and deterministic; a mechanism (singular stiffness) returns null, never a number
 */

export interface FrameNode {
  readonly x: number;
  readonly z: number;
  /** Restrained degrees of freedom. */
  readonly fix?: { readonly ux?: boolean; readonly uz?: boolean; readonly rot?: boolean };
}

export interface FrameMember {
  readonly from: number;
  readonly to: number;
  /** Axial stiffness E A, N. */
  readonly ea: number;
  /** Bending stiffness E I, N mm2. */
  readonly ei: number;
}

export interface FrameLoad {
  readonly node: number;
  readonly fx: number;
  readonly fz: number;
}

export interface MemberForces {
  /** Tension positive, N. */
  readonly axialN: number;
  /** Bending moments at the two ends, N mm (sign by the member's local axes). */
  readonly momentFromNmm: number;
  readonly momentToNmm: number;
  readonly shearFromN: number;
}

export interface FrameSolution {
  /** [ux, uz, rotation] per node. */
  readonly displacements: readonly (readonly [number, number, number])[];
  /** Support reactions [rx, rz, moment] per restrained node (others [0, 0, 0]). */
  readonly reactions: readonly (readonly [number, number, number])[];
  readonly members: readonly MemberForces[];
}

type Matrix = number[][];

const cell = (matrix: Matrix, row: number, column: number): number => (matrix[row] as number[])[column] as number;

/** Solves `a x = b` in place by Gaussian elimination with partial pivoting; null when singular. */
function solveLinear(a: Matrix, b: number[]): number[] | null {
  const n = b.length;
  let scale = 0;
  for (const row of a) for (const value of row) scale = Math.max(scale, Math.abs(value));
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++)
      if (Math.abs((a[row] as number[])[column] as number) > Math.abs((a[pivot] as number[])[column] as number)) pivot = row;
    const pivotRow = a[pivot] as number[];
    if (Math.abs(pivotRow[column] as number) <= scale * 1e-14) return null;
    [a[column], a[pivot]] = [pivotRow, a[column] as number[]];
    [b[column], b[pivot]] = [b[pivot] as number, b[column] as number];
    const head = a[column] as number[];
    for (let row = column + 1; row < n; row++) {
      const target = a[row] as number[];
      const factor = (target[column] as number) / (head[column] as number);
      if (factor === 0) continue;
      for (let k = column; k < n; k++) target[k] = (target[k] as number) - factor * (head[k] as number);
      b[row] = (b[row] as number) - factor * (b[column] as number);
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    const target = a[row] as number[];
    let sum = b[row] as number;
    for (let k = row + 1; k < n; k++) sum -= (target[k] as number) * (x[k] as number);
    x[row] = sum / (target[row] as number);
  }
  return x;
}

interface Geometry {
  readonly length: number;
  readonly c: number;
  readonly s: number;
}

function geometryOf(nodes: readonly FrameNode[], member: FrameMember): Geometry | null {
  const [a, b] = [nodes[member.from], nodes[member.to]];
  if (a === undefined || b === undefined) return null;
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  return length > 0 ? { length, c: (b.x - a.x) / length, s: (b.z - a.z) / length } : null;
}

/** Local 6x6 stiffness of a beam-column (axial, shear, moment at each end). */
function localStiffness(ea: number, ei: number, length: number): Matrix {
  const [l2, l3] = [length * length, length * length * length];
  const [a, b, c, d] = [ea / length, (12 * ei) / l3, (6 * ei) / l2, (4 * ei) / length];
  const e = (2 * ei) / length;
  return [
    [a, 0, 0, -a, 0, 0],
    [0, b, c, 0, -b, c],
    [0, c, d, 0, -c, e],
    [-a, 0, 0, a, 0, 0],
    [0, -b, -c, 0, b, -c],
    [0, c, e, 0, -c, d],
  ];
}

/** Transforms local to global: u_local = T u_global. */
function transform({ c, s }: Geometry): Matrix {
  return [
    [c, s, 0, 0, 0, 0],
    [-s, c, 0, 0, 0, 0],
    [0, 0, 1, 0, 0, 0],
    [0, 0, 0, c, s, 0],
    [0, 0, 0, -s, c, 0],
    [0, 0, 0, 0, 0, 1],
  ];
}

const dofs = (node: number): number[] => [node * 3, node * 3 + 1, node * 3 + 2];

/** The displacements, reactions and member forces of the frame, or null when it is a mechanism or a member is degenerate. */
export function solveFrame(
  nodes: readonly FrameNode[],
  members: readonly FrameMember[],
  loads: readonly FrameLoad[],
): FrameSolution | null {
  const total = nodes.length * 3;
  const stiffness: Matrix = Array.from({ length: total }, () => new Array<number>(total).fill(0));
  const geometries: Geometry[] = [];
  for (const member of members) {
    const geometry = geometryOf(nodes, member);
    if (geometry === null) return null;
    geometries.push(geometry);
    const t = transform(geometry);
    const k = localStiffness(member.ea, member.ei, geometry.length);
    const global: Matrix = Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => {
        let sum = 0;
        for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) sum += cell(t, p, i) * cell(k, p, q) * cell(t, q, j);
        return sum;
      }),
    );
    const map = [...dofs(member.from), ...dofs(member.to)];
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++)
        (stiffness[map[i] as number] as number[])[map[j] as number] =
          cell(stiffness, map[i] as number, map[j] as number) + cell(global, i, j);
  }
  const force = new Array<number>(total).fill(0);
  for (const load of loads) {
    force[load.node * 3] = (force[load.node * 3] as number) + load.fx;
    force[load.node * 3 + 1] = (force[load.node * 3 + 1] as number) + load.fz;
  }
  const restrained = (dof: number): boolean => {
    const fix = nodes[Math.floor(dof / 3)]?.fix;
    return fix !== undefined && (dof % 3 === 0 ? fix.ux === true : dof % 3 === 1 ? fix.uz === true : fix.rot === true);
  };
  const free = Array.from({ length: total }, (_, dof) => dof).filter((dof) => !restrained(dof));
  const reduced = solveLinear(
    free.map((i) => free.map((j) => (stiffness[i] as number[])[j] as number)),
    free.map((i) => force[i] as number),
  );
  if (reduced === null || reduced.some((value) => !Number.isFinite(value))) return null;
  const u = new Array<number>(total).fill(0);
  free.forEach((dof, k) => (u[dof] = reduced[k] as number));
  const reactions = nodes.map((_, node): [number, number, number] => {
    const row = dofs(node).map((dof) =>
      restrained(dof)
        ? (stiffness[dof] as number[]).reduce((sum, value, j) => sum + value * (u[j] as number), 0) - (force[dof] as number)
        : 0,
    );
    return [row[0] as number, row[1] as number, row[2] as number];
  });
  const forces = members.map((member, index): MemberForces => {
    const geometry = geometries[index] as Geometry;
    const t = transform(geometry);
    const k = localStiffness(member.ea, member.ei, geometry.length);
    const map = [...dofs(member.from), ...dofs(member.to)];
    const local = t.map((row) => row.reduce((sum, value, j) => sum + value * (u[map[j] as number] as number), 0));
    const f = k.map((row) => row.reduce((sum, value, j) => sum + value * (local[j] as number), 0));
    return { axialN: f[3] as number, momentFromNmm: f[2] as number, momentToNmm: f[5] as number, shearFromN: f[1] as number };
  });
  return {
    displacements: nodes.map((_, node) => [u[node * 3] as number, u[node * 3 + 1] as number, u[node * 3 + 2] as number]),
    reactions,
    members: forces,
  };
}
