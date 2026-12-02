/** Mesh prims of a USD export: an entity's local-frame geometry as a `Mesh` (points, faceVertexCounts / Indices, normals, primvars:st, displayColor). */

import type { Entity, Vec3 } from '../../../model/types';
import { localTriangles } from '../../../geometry/solidTriangles';
import { hexToLinear } from '../colorSpace';
import { primBlock, usdArray, usdTuple, usdTupleArray } from './usdText';
import { tupleExtent } from '../../../lib/extent';
import { vec3At } from '../../../lib/vec3';

export interface LocalMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly uvs?: ArrayLike<number>;
  readonly normals?: ArrayLike<number>;
}

/** The geometry of `entity` before its placement (mesh solids: their stored indexed mesh with uvs / normals; other solids: welded triangles), or null without triangles. */
export function localMeshOf(entity: Entity): LocalMesh | null {
  if (entity.kind === 'mesh') {
    const { positions, indices, uvs, normals } = entity.mesh;
    if (indices.length < 3 || positions.length < 9) return null;
    const vertexCount = positions.length / 3;
    return {
      positions,
      indices,
      ...(uvs !== undefined && uvs.length === vertexCount * 2 ? { uvs } : {}),
      ...(normals !== undefined && normals.length === positions.length ? { normals } : {}),
    };
  }
  const triangles = localTriangles(entity);
  if (triangles.length === 0) return null;
  const vertexOf = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const triangle of triangles)
    for (const [x, y, z] of triangle) {
      const key = `${x},${y},${z}`;
      let index = vertexOf.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        vertexOf.set(key, index);
        positions.push(x, y, z);
      }
      indices.push(index);
    }
  return { positions, indices };
}

function extentOf(positions: ArrayLike<number>): [Vec3, Vec3] {
  const { min, max } = tupleExtent(positions, 3);
  return [vec3At(min, 0), vec3At(max, 0)];
}

/** The `def Mesh` block named `name` of `mesh`; `binding` is the Material path, `color` the display colour of the entity. */
export function meshBlock(name: string, mesh: LocalMesh, color: string, binding: string | null): string[] {
  const triangleCount = Math.floor(mesh.indices.length / 3);
  const [min, max] = extentOf(mesh.positions);
  const body = [
    `int[] faceVertexCounts = ${usdArray(new Array<number>(triangleCount).fill(3))}`,
    `int[] faceVertexIndices = ${usdArray(Array.from({ length: triangleCount * 3 }, (_, i) => mesh.indices[i] ?? 0))}`,
    `point3f[] points = ${usdTupleArray(mesh.positions, 3)}`,
    `float3[] extent = [${usdTuple(min)}, ${usdTuple(max)}]`,
    'uniform token subdivisionScheme = "none"',
    'uniform bool doubleSided = true',
    `color3f[] primvars:displayColor = [${usdTuple(hexToLinear(color))}] ( interpolation = "constant" )`,
  ];
  if (mesh.normals !== undefined) body.push(`normal3f[] normals = ${usdTupleArray(mesh.normals, 3)} ( interpolation = "vertex" )`);
  if (mesh.uvs !== undefined) body.push(`texCoord2f[] primvars:st = ${usdTupleArray(mesh.uvs, 2)} ( interpolation = "vertex" )`);
  if (binding !== null) body.push(`rel material:binding = <${binding}>`);
  return primBlock('Mesh', name, binding === null ? [] : ['prepend apiSchemas = ["MaterialBindingAPI"]'], body);
}
