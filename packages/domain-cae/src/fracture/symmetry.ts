/** Symmetric half-models of compute_k_from_fe: the free edge on the crack line ahead of the tip must be a symmetry condition (mode I only). */

import type { AnalysisCase, FeaConstraint, FeMeshArtifact } from '@core/model/analysis';
import type { Refusal } from './codes';
import type { PlaneModel, RingResult } from './interactionIntegral';

const ALIGN_TOLERANCE = 1e-9;
const NODE_TOLERANCE = 1e-9;
const NORMAL_DOF = { x: 'ux', y: 'uy' } as const;

export interface CrackLine {
  readonly tip: readonly [number, number];
  /** Radians from +x. */
  readonly angle: number;
}

/** The global axis the crack line is normal to when it is axis-aligned (a symmetry plane the deck can express), else null. */
function normalAxis(angle: number): 'x' | 'y' | null {
  if (Math.abs(Math.sin(angle)) <= ALIGN_TOLERANCE) return 'y';
  return Math.abs(Math.cos(angle)) <= ALIGN_TOLERANCE ? 'x' : null;
}

const nodesOf = (mesh: FeMeshArtifact, constraint: FeaConstraint): readonly number[] => mesh.nodeSets[`C_${constraint.id}`] ?? [];

/** Position of a node in the crack frame, or null when it is not in the model. */
const localOf = (model: PlaneModel, line: CrackLine, id: number): readonly [number, number] | null => {
  const point = model.coords.get(id);
  if (point === undefined) return null;
  const [dx, dy] = [point[0] - line.tip[0], point[1] - line.tip[1]];
  const [c, s] = [Math.cos(line.angle), Math.sin(line.angle)];
  return [c * dx + s * dy, -s * dx + c * dy];
};

/** True when `constraint` keeps the normal translation of its nodes at zero and nothing else (a symmetry plane / roller on the crack line). */
function isSymmetryOnLine(constraint: FeaConstraint, nodes: readonly number[], model: PlaneModel, line: CrackLine, size: number): boolean {
  const axis = normalAxis(line.angle);
  if (axis === null) return false;
  if (constraint.kind === 'symmetry') return nodes.every((id) => Math.abs(localOf(model, line, id)?.[1] ?? 0) <= size);
  if (constraint.kind !== 'displacement') return false;
  const dofs = Object.entries(constraint.dofs ?? {});
  return dofs.length === 1 && dofs[0]?.[0] === NORMAL_DOF[axis] && dofs[0][1] === 0;
}

/** Keys (C_<id>) of the constraints that are valid symmetry conditions on the crack line, and a predicate for the nodes of the crack line ahead of the tip. */
export function symmetryConstraints(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  line: CrackLine,
  rings: readonly RingResult[],
): { readonly keys: ReadonlySet<string>; readonly onLineAhead: (id: number) => boolean } {
  const size = NODE_TOLERANCE * rings.reduce((largest, ring) => Math.max(largest, ring.innerRadius), 0);
  const keys = new Set<string>();
  for (const constraint of Object.values(analysis.constraints))
    if (isSymmetryOnLine(constraint, nodesOf(mesh, constraint), model, line, size)) keys.add(`C_${constraint.id}`);
  const onLineAhead = (id: number): boolean => {
    const local = localOf(model, line, id);
    return local !== null && Math.abs(local[1]) <= size && local[0] >= -size;
  };
  return { keys, onLineAhead };
}

/**
 * Refusal of a half-model whose free edge on the crack line ahead of the tip is not covered by a symmetry condition, or null (full model, or valid half-model).
 * @invariant valid: kind symmetry (nodes all on the crack line) or a displacement support fixing only the normal dof (ux / uy = 0) of an axis-aligned crack line
 * @failure mixedMode on a half-model, non-axis-aligned crack line, or a node of the edge outside every symmetry support -> FRC_SYMMETRY_UNSUPPORTED
 */
export function symmetryRefusal(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  line: CrackLine,
  rings: readonly RingResult[],
  mixedMode: boolean,
): Refusal | null {
  const edge = [...new Set(rings.flatMap((ring) => ring.symmetryNodes))];
  if (edge.length === 0) return null;
  const refuse = (message: string): Refusal => ({ code: 'FRC_SYMMETRY_UNSUPPORTED', message });
  if (mixedMode)
    return refuse(
      'mixedMode was requested on a symmetric half-model: a half-model gives mode I only (K_II = 0 by symmetry); mesh the full plate',
    );
  if (normalAxis(line.angle) === null)
    return refuse('the crack line is not axis-aligned, so no symmetry support can be stated on its free edge; mesh the full plate');
  const { keys } = symmetryConstraints(analysis, mesh, model, line, rings);
  const covered = new Set([...keys].flatMap((key) => mesh.nodeSets[key] ?? []));
  const missing = edge.filter((id) => !covered.has(id));
  if (missing.length === 0) return null;
  const others = Object.values(analysis.constraints)
    .filter((constraint) => !keys.has(`C_${constraint.id}`) && nodesOf(mesh, constraint).some((id) => missing.includes(id)))
    .map((constraint) => `${constraint.kind} support '${constraint.name}'`);
  return refuse(
    `the free edge on the crack line ahead of the tip (a symmetric half-model) is not a symmetry condition at node(s) ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''}` +
      `${others.length === 0 ? ': no support acts there' : `: instead ${others.join(', ')} act there`}; ` +
      'add a symmetry support (or a displacement support with only the normal dof 0) on the whole edge, or mesh the full plate',
  );
}
