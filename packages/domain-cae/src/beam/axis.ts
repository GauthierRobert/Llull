/** The axis and section 1-axis of a meshed beam part as the mesh has them (05 §13.x): a contact join may tilt a member, so the stored 1-axis is made normal to the mesh axis. */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { normalize3, sub3 } from '@lib/vec3';
import { normalToAxis } from './geometry';

type Block = FeMeshArtifact['blocks'][number];

/** Node ids of a beam block in order along the part (consecutive elements share their end node). */
export const chainOf = (block: Block): number[] =>
  block.elements.flatMap((element, index) => (index === 0 ? element.slice(1) : element.slice(2)));

/** Unit axis from the first to the last node of `block`; null when the block has no two distinct nodes in the mesh. */
export function meshAxisOf(mesh: FeMeshArtifact, block: Block): Vec3 | null {
  const ids = chainOf(block);
  const first = mesh.nodes.find(([id]) => id === ids.at(0));
  const last = mesh.nodes.find(([id]) => id === ids.at(-1));
  if (first === undefined || last === undefined || first[0] === last[0]) return null;
  return normalize3(sub3([last[1], last[2], last[3]], [first[1], first[2], first[3]]));
}

/** The stored 1-axis made exactly normal to the mesh axis (a member tilted by a contact join keeps a right-handed section frame); the stored one when it is parallel to it. */
export const sectionAxisOf = (axis: Vec3, orientation: Vec3): Vec3 => normalToAxis(axis, orientation) ?? orientation;
