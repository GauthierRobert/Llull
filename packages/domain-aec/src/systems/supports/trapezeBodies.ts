/**
 * Derived display body of a trapeze (`<trapezeId>/body`, L8): the strut across the services, a rod / post at each end and the structure part at its steel or
 * reference. Rebuilt with the supports; display proportions only (the strut section is its row's `heightMm` deep and `STRUT_WIDTH_MM` wide).
 */

import type { MeshData, MeshSolidEntity, Vec2 } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { sweepMesh } from '../../shared/mesh';
import { DEFAULT_STRUT_MM, partHeight, type ResolvedTrapeze } from './resolveTrapeze';

export const SUPPORT_LAYER_ID = 'layer-pipe-supports';
const STRUT_WIDTH_MM = 41;
const ROD_MM = 20;
const MIN_PART_MM = 20;
const PLATE_MM = 100;

const rectangle = (width: number, depth: number): Vec2[] => [
  [-width / 2, -depth / 2],
  [width / 2, -depth / 2],
  [width / 2, depth / 2],
  [-width / 2, depth / 2],
];

/** Vertical extents [low, high] of one rod / post and of the part at its structure end, absolute mm. */
export function rodStack(resolved: ResolvedTrapeze, side: 0 | 1): { connector: [number, number]; structure: [number, number] } {
  const rod = resolved.rods[side];
  const part = Math.max(MIN_PART_MM, partHeight(resolved.structure));
  return resolved.trapeze.mounting === 'hung'
    ? {
        connector: [resolved.bottomMm, resolved.bottomMm + rod.lengthMm],
        structure: [resolved.bottomMm + rod.lengthMm, resolved.bottomMm + rod.lengthMm + part],
      }
    : {
        connector: [resolved.bottomMm - rod.lengthMm, resolved.bottomMm],
        structure: [resolved.bottomMm - rod.lengthMm - part, resolved.bottomMm - rod.lengthMm],
      };
}

function column(xy: readonly [number, number], [z0, z1]: [number, number], width: number): MeshData | null {
  return z1 > z0 ? sweepMesh(rectangle(width, width), [], [xy[0], xy[1], z0], [xy[0], xy[1], z1], 0, 1) : null;
}

/** Strut axis end points at the strut centre height, mm. */
export function strutEnds(resolved: ResolvedTrapeze): [Vec3, Vec3] {
  const [left, right] = resolved.rods;
  const z = (resolved.topMm + resolved.bottomMm) / 2;
  const over = resolved.trapeze.overhangMm === undefined ? 0 : resolved.trapeze.overhangMm;
  return [
    [left.xy[0] - resolved.axis[0] * over, left.xy[1] - resolved.axis[1] * over, z],
    [right.xy[0] + resolved.axis[0] * over, right.xy[1] + resolved.axis[1] * over, z],
  ];
}

/** One mesh from several (null entries are skipped). */
export function mergeMeshes(meshes: readonly (MeshData | null)[]): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    if (mesh === null) continue;
    const offset = positions.length / 3;
    for (const value of mesh.positions) positions.push(value);
    for (const index of mesh.indices) indices.push(index + offset);
  }
  return { positions, indices };
}

export function trapezeBody(resolved: ResolvedTrapeze): MeshSolidEntity {
  const [start, end] = strutEnds(resolved);
  const strut = sweepMesh(rectangle(STRUT_WIDTH_MM, resolved.topMm - resolved.bottomMm || DEFAULT_STRUT_MM), [], start, end, 0, 1);
  const meshes = [
    strut,
    ...([0, 1] as const).flatMap((side) => {
      const stack = rodStack(resolved, side);
      const xy = resolved.rods[side].xy;
      return [column(xy, stack.connector, ROD_MM), column(xy, stack.structure, PLATE_MM)];
    }),
  ];
  return {
    id: `${resolved.trapeze.id}/body`,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: SUPPORT_LAYER_ID,
    color: '#b5651d',
    name: `trapeze ${resolved.trapeze.mark} (${resolved.trapeze.strut})`,
    tags: [
      'pipe-support-assembly',
      `trapeze:${resolved.trapeze.id}`,
      ...resolved.trapeze.services.map((service) => `pipe-run:${service.runId}`),
    ],
    mesh: mergeMeshes(meshes),
  };
}
