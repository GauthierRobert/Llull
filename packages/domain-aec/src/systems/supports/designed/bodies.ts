/** Derived body and clash boxes of a designed support (L8): every member a box of its section, merged into one read-only mesh `<id>/body` (id prefix `hdsg-`). */

import type { MeshSolidEntity, Vec2 } from '@core/model/types';
import type { ExternalBody } from '../../../industrial/clash/clashSources';
import { sweepMesh } from '../../../shared/mesh';
import { SUPPORT_LAYER_ID, mergeMeshes } from '../trapezeBodies';
import type { DesignedMember, ResolvedDesigned } from './resolve';

const rectangle = (width: number, depth: number): Vec2[] => [
  [-width / 2, -depth / 2],
  [width / 2, -depth / 2],
  [width / 2, depth / 2],
  [-width / 2, depth / 2],
];

/** Posts are drawn depth x depth; the horizontal member is depth high and as wide. */
export function designedBody(resolved: ResolvedDesigned): MeshSolidEntity {
  const meshes = resolved.members.map((member) =>
    sweepMesh(rectangle(resolved.depthMm, resolved.depthMm), [], member.from, member.to, 0, 1),
  );
  const { designed } = resolved;
  return {
    id: `${designed.id}/body`,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: SUPPORT_LAYER_ID,
    color: '#b5651d',
    name: `designed support ${designed.mark} (${designed.frame}, ${designed.section})`,
    tags: ['pipe-support-assembly', `designed-support:${designed.id}`, `pipe-run:${designed.runId}`],
    mesh: mergeMeshes(meshes),
  };
}

/** The members as clash boxes (group = support id), connected to the pipe run. */
export function designedBoxes(resolved: ResolvedDesigned): ExternalBody[] {
  const id = resolved.designed.id;
  return resolved.members.map((member: DesignedMember): ExternalBody => {
    const [a, b] = [member.from, member.to];
    const length = member.lengthMm;
    const axis = length === 0 ? [1, 0, 0] : [(b[0] - a[0]) / length, (b[1] - a[1]) / length, (b[2] - a[2]) / length];
    const vertical = Math.abs(axis[2] ?? 0) > 0.5;
    const first = vertical ? [1, 0, 0] : axis;
    const second = vertical ? [0, 1, 0] : [-(axis[1] ?? 0), axis[0] ?? 0, 0];
    const third = vertical ? [0, 0, 1] : [0, 0, 1];
    return {
      id: `${id}/${member.name}`,
      kind: 'solid',
      group: id,
      connectedTo: [resolved.designed.runId],
      box: {
        center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
        axes: [first as [number, number, number], second as [number, number, number], third as [number, number, number]],
        half: vertical
          ? [resolved.depthMm / 2, resolved.depthMm / 2, length / 2]
          : [length / 2, resolved.depthMm / 2, resolved.depthMm / 2],
      },
    };
  });
}
