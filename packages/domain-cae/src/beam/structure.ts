/** Structures of a beam mesh (05 §13.x): the parts that share nodes, the check that the constraints hold each one (all 6 rigid-body modes), and the joint notes of the fea_mesh summary. */

import type { FeaConstraint } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { maxOf } from '@lib/arrayExtrema';
import { add3, cross3, len3, scale3, sub3 } from '@lib/vec3';
import type { MeshRequest } from '../hash/meshRequest';
import { JOINT_FRACTION, type ContactMove, type Joint } from './joints';
import type { BeamRefusal } from './section';

const text = (value: number): string => String(Number(value.toPrecision(6)));
const DOF_OF = { ux: 1, uy: 2, uz: 3, rx: 4, ry: 5, rz: 6 } as const;
/** A pivot below this (rows scaled to unit translation and unit rotation x extent) is zero. */
const PIVOT = 1e-9;

/** Constrained dofs (1-3 translations, 4-6 rotations) of a constraint kind on a beam node; symmetry has no beam form (the deck refuses it), so it constrains nothing here. */
function dofsOf(constraint: FeaConstraint): readonly number[] {
  if (constraint.kind === 'fixed') return [1, 2, 3, 4, 5, 6];
  if (constraint.kind === 'pinned') return [1, 2, 3];
  if (constraint.kind !== 'displacement') return [];
  return Object.keys(constraint.dofs ?? {}).flatMap((name) => (name in DOF_OF ? [DOF_OF[name as keyof typeof DOF_OF]] : []));
}

/** Entry of a dense matrix known to be in range. */
const entry = (matrix: readonly (readonly number[])[], row: number, column: number): number =>
  (matrix[row] as readonly number[])[column] as number;

/** Reduced row echelon form of `rows` (6 columns): the matrix and its pivot columns. */
function echelon(rows: number[][]): { readonly matrix: number[][]; readonly pivots: number[] } {
  const matrix = rows.map((row) => [...row]);
  const pivots: number[] = [];
  let top = 0;
  for (let column = 0; column < 6 && top < matrix.length; column++) {
    let best = top;
    for (let row = top + 1; row < matrix.length; row++)
      if (Math.abs(entry(matrix, row, column)) > Math.abs(entry(matrix, best, column))) best = row;
    const pivotRow = matrix[best];
    if (pivotRow === undefined || Math.abs(pivotRow[column] ?? 0) < PIVOT) continue;
    matrix[best] = matrix[top] ?? pivotRow;
    matrix[top] = pivotRow.map((value) => value / (pivotRow[column] as number));
    const normalized = matrix[top] ?? pivotRow;
    for (let row = 0; row < matrix.length; row++) {
      const other = matrix[row];
      if (row === top || other === undefined) continue;
      const factor = other[column] ?? 0;
      matrix[row] = other.map((value, index) => value - factor * (normalized[index] ?? 0));
    }
    pivots.push(column);
    top += 1;
  }
  return { matrix, pivots };
}

/** The free rigid motions left by `rows` (each: [t, omega x extent]) in words: a translation direction, or the rotation axis through a point. */
function freeMotions(rows: number[][], centre: Vec3, extent: number, toDocument: number, unit: string): string[] {
  const { matrix, pivots } = echelon(rows);
  const direction = (vector: Vec3): string => vector.map((value) => text(Number(value.toFixed(3)))).join(', ');
  return [0, 1, 2, 3, 4, 5]
    .filter((column) => !pivots.includes(column))
    .map((free) => {
      const x = [0, 0, 0, 0, 0, 0];
      x[free] = 1;
      pivots.forEach((pivot, row) => {
        x[pivot] = -(matrix[row]?.[free] ?? 0);
      });
      const t: Vec3 = [x[0] as number, x[1] as number, x[2] as number];
      const omega: Vec3 = [(x[3] as number) / extent, (x[4] as number) / extent, (x[5] as number) / extent];
      const turn = len3(omega);
      if (turn * extent < PIVOT) return `translation along (${direction(scale3(t, 1 / len3(t)))})`;
      const through = add3(centre, scale3(cross3(omega, t), 1 / (turn * turn)));
      return `rotation about the axis along (${direction(scale3(omega, 1 / turn))}) through (${through.map((value) => text(value * toDocument)).join(', ')}) ${unit}`;
    });
}

/**
 * Every structure (parts connected by joints) must have its rigid-body motions removed by the constraints: the constrained dofs of its nodes, written as equations on the
 * 6 rigid-body parameters (translation and rotation about its centroid), must have rank 6. Skipped only when the case has no constraint with nodes at all (the deck refuses
 * that: FEA_NO_CONSTRAINTS; a fully free model stays allowed, e.g. modal) and for free-body (inertia relief) supports.
 * @failure a structure left with a free rigid-body motion -> FEA_BEAM_STRUCTURE_FLOATING naming its parts and the free motions
 */
export function floatingStructure(
  doc: CadDocument,
  request: MeshRequest,
  structures: readonly (readonly string[])[],
  nodeSets: Readonly<Record<string, readonly number[]>>,
  partNodes: ReadonlyMap<string, readonly number[]>,
  positions: ReadonlyMap<number, Vec3>,
): (BeamRefusal & { readonly parts: readonly string[] }) | null {
  const analysisCase = doc.analysis?.cases[request.analysisId];
  const constrained = new Map<number, Set<number>>();
  for (const id of analysisCase?.constraintOrder ?? []) {
    const constraint = analysisCase?.constraints[id];
    if (constraint === undefined) continue;
    if (constraint.freeBody === true) return null;
    for (const node of nodeSets[`C_${id}`] ?? []) constrained.set(node, new Set([...(constrained.get(node) ?? []), ...dofsOf(constraint)]));
  }
  if ([...constrained.values()].every((dofs) => dofs.size === 0)) return null;
  const scale = request.lengthToAnalysis;
  for (const parts of structures) {
    const nodes = [...new Set(parts.flatMap((part) => partNodes.get(part) ?? []))];
    const points = nodes.flatMap((node) => {
      const found = positions.get(node);
      return found === undefined ? [] : [found];
    });
    const centre = scale3(
      points.reduce<Vec3>((sum, point) => add3(sum, point), [0, 0, 0]),
      1 / Math.max(1, points.length),
    );
    const extent = Math.max(1e-12, maxOf(points.map((point) => len3(sub3(point, centre)))));
    const rows: number[][] = [];
    for (const node of nodes) {
      const point = positions.get(node);
      if (point === undefined) continue;
      const radius = sub3(point, centre);
      for (const dof of constrained.get(node) ?? []) {
        const unit: Vec3 = dof <= 3 ? [dof === 1 ? 1 : 0, dof === 2 ? 1 : 0, dof === 3 ? 1 : 0] : [0, 0, 0];
        const turn = dof <= 3 ? cross3(radius, unit) : [dof === 4 ? 1 : 0, dof === 5 ? 1 : 0, dof === 6 ? 1 : 0];
        rows.push([...unit, ...turn.map((value) => (dof <= 3 ? value / extent : value))]);
      }
    }
    if (echelon(rows).pivots.length === 6) continue;
    const motions = freeMotions(rows, centre, extent, 1 / scale, request.documentUnit);
    const rotates = motions.some((motion) => motion.startsWith('rotation'));
    return {
      parts,
      code: 'FEA_BEAM_STRUCTURE_FLOATING',
      message: `beam part(s) ${parts.join(', ')} form a structure whose supports leave ${motions.length} rigid-body motion(s) free (${motions.join('; ')}), so its stiffness is singular: add or extend a support on it, or join it to the supported frame (ends within the joint tolerance of ${JOINT_FRACTION} of the smallest section depth, or inside the other member's section outline)${rotates ? '; a member pinned at both ends can still turn about its own axis: restrain that rotation at one end with a displacement support (rx: 0 for an x-axis member, ry: 0 / rz: 0 otherwise) or fix one end' : ''}`,
    };
  }
  return null;
}

/** Lines of the fea_mesh summary about the joints: the tolerance (document units), the shared nodes with their positions and parts, the contact moves, the structure count. */
export function jointNotes(
  joints: readonly Joint[],
  structures: readonly (readonly string[])[],
  tolerance: number,
  request: MeshRequest,
  contacts: {
    readonly moves: readonly ContactMove[];
    readonly lengths: ReadonlyMap<string, { readonly before: number; readonly after: number }>;
  },
): string[] {
  const unit = request.documentUnit;
  const scale = request.lengthToAnalysis;
  if (request.entityIds.length < 2) return [];
  const where = (joint: Joint): string =>
    `node ${joint.node} at (${joint.point.map((value) => text(value / scale)).join(', ')}) ${unit} joins ${joint.parts.join(' + ')}`;
  const moveText = (move: ContactMove): string => {
    const length = contacts.lengths.get(move.entityId) as { readonly before: number; readonly after: number };
    const offset = len3(sub3(move.to, move.from)) / scale;
    return `contact joint: the ${move.end} of '${move.entityId}' lay inside the section of '${move.onto}' and was moved ${text(offset)} ${unit} onto its axis (length of '${move.entityId}' ${text(length.before / scale)} -> ${text(length.after / scale)} ${unit})`;
  };
  return [
    `joint tolerance ${text(tolerance / scale)} ${unit} (${JOINT_FRACTION} of the smallest section depth)`,
    joints.length === 0 ? 'no joints (no beam ends meet)' : `${joints.length} rigid joint(s): ${joints.map(where).join('; ')}`,
    ...contacts.moves.map(moveText),
    `${structures.length} structure(s): ${structures.map((parts) => parts.join(' + ')).join(' | ')}`,
  ];
}
