// Message protocol of the geometry worker (pure, three.js without the DOM): a mesh solid's data in, the attribute arrays of its render
// geometry (`buildMeshSolidGeometry`: crease normals, stored normals / UVs) out, transferred.

import type * as THREE from 'three';
import type { MeshData } from '@core/model/types';
import { buildMeshSolidGeometry } from '../entities/meshSolidGeometry';

export interface FullGeometryRequest {
  readonly key: number;
  readonly mesh: MeshData;
}

/**
 * The mesh as posted: its arrays as typed arrays, which the structured clone copies in one block (a plain array of a 330 000-triangle
 * crown took ~0.5 s per message on the main thread). `unpackMesh` restores plain arrays in the worker.
 */
export function packMesh({ positions, indices, uvs, normals }: MeshData): MeshData {
  const mesh = {
    positions: Float64Array.from(positions),
    indices: Uint32Array.from(indices),
    ...(uvs !== undefined ? { uvs: Float64Array.from(uvs) } : {}),
    ...(normals !== undefined ? { normals: Float64Array.from(normals) } : {}),
  };
  return mesh as unknown as MeshData;
}

/** Inverse of `packMesh` (plain arrays, as the geometry builder expects). */
export function unpackMesh({ positions, indices, uvs, normals }: MeshData): MeshData {
  return {
    positions: Array.from(positions),
    indices: Array.from(indices),
    ...(uvs !== undefined ? { uvs: Array.from(uvs) } : {}),
    ...(normals !== undefined ? { normals: Array.from(normals) } : {}),
  };
}

export interface FullGeometryAnswer {
  readonly key: number;
  readonly attributes: ReadonlyArray<{ readonly name: string; readonly array: Float32Array; readonly itemSize: number }>;
  readonly index: Uint32Array | null;
  /** The `uv` attribute is the mesh's own (SolidMeshShell then keeps it instead of box-projecting). */
  readonly storedUvs: boolean;
  /** Bounding sphere (centre x, y, z, radius), computed here so the main thread never walks a large mesh for it; absent when empty. */
  readonly sphere?: readonly [number, number, number, number];
}

export function answerFullGeometry({ key, mesh }: FullGeometryRequest): {
  readonly answer: FullGeometryAnswer;
  readonly transfer: ArrayBuffer[];
} {
  const geometry = buildMeshSolidGeometry(unpackMesh(mesh));
  const attributes = Object.entries(geometry.attributes).map(([name, attribute]) => ({
    name,
    array: Float32Array.from((attribute as THREE.BufferAttribute).array),
    itemSize: attribute.itemSize,
  }));
  const index = geometry.index === null ? null : Uint32Array.from(geometry.index.array);
  const storedUvs = geometry.userData['storedUvs'] === true;
  geometry.computeBoundingSphere();
  const bound = geometry.boundingSphere;
  const sphere = bound === null ? undefined : ([bound.center.x, bound.center.y, bound.center.z, bound.radius] as const);
  geometry.dispose();
  const transfer = [
    ...attributes.map(({ array }) => array.buffer as ArrayBuffer),
    ...(index === null ? [] : [index.buffer as ArrayBuffer]),
  ];
  return { answer: { key, attributes, index, storedUvs, ...(sphere === undefined ? {} : { sphere }) }, transfer };
}
