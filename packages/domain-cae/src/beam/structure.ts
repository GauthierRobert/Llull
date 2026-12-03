/** Structures of a beam mesh (05 §13.x): the parts that share nodes, the check that each is supported, and the joint notes of the fea_mesh summary. */

import type { CadDocument } from '@core/model/types';
import type { MeshRequest } from '../hash/meshRequest';
import { JOINT_FRACTION, type Joint } from './joints';
import type { BeamRefusal } from './section';

const text = (value: number): string => String(Number(value.toPrecision(6)));

/**
 * A structure (parts connected by joints) none of whose nodes is constrained, while another is: it would float (singular stiffness), so the mesh is refused by name.
 * Skipped for modal analyses (a free body is a legitimate set of modes) and when no constraint has nodes at all (the deck refuses that: FEA_NO_CONSTRAINTS).
 * @failure an unsupported structure -> FEA_BEAM_STRUCTURE_FLOATING naming its parts
 */
export function floatingStructure(
  doc: CadDocument,
  request: MeshRequest,
  structures: readonly (readonly string[])[],
  nodeSets: Readonly<Record<string, readonly number[]>>,
  partNodes: ReadonlyMap<string, readonly number[]>,
): BeamRefusal | null {
  if (doc.analysis?.cases[request.analysisId]?.type === 'modal') return null;
  const supported = new Set(
    Object.entries(nodeSets)
      .filter(([key]) => key.startsWith('C_'))
      .flatMap(([, nodes]) => nodes),
  );
  if (supported.size === 0) return null;
  const floating = structures.find((parts) => !parts.some((part) => (partNodes.get(part) ?? []).some((node) => supported.has(node))));
  if (floating === undefined) return null;
  return {
    code: 'FEA_BEAM_STRUCTURE_FLOATING',
    message: `beam part(s) ${floating.join(', ')} form a structure with no support (they share no node with any other part and no constraint reaches them), so it would float: add a support on it, or join it to the supported frame (end nodes within the joint tolerance of ${JOINT_FRACTION} of the smallest section depth)`,
  };
}

/** Lines of the fea_mesh summary about the joints: the tolerance (document units), the shared nodes with their positions and parts, the structure count. */
export function jointNotes(
  joints: readonly Joint[],
  structures: readonly (readonly string[])[],
  tolerance: number,
  request: MeshRequest,
): string[] {
  const unit = request.documentUnit;
  const scale = request.lengthToAnalysis;
  if (request.entityIds.length < 2) return [];
  const where = (joint: Joint): string =>
    `node ${joint.node} at (${joint.point.map((value) => text(value / scale)).join(', ')}) ${unit} joins ${joint.parts.join(' + ')}`;
  return [
    `joint tolerance ${text(tolerance / scale)} ${unit} (${JOINT_FRACTION} of the smallest section depth)`,
    joints.length === 0 ? 'no joints (no beam ends meet)' : `${joints.length} rigid joint(s): ${joints.map(where).join('; ')}`,
    `${structures.length} structure(s): ${structures.map((parts) => parts.join(' + ')).join(' | ')}`,
  ];
}
