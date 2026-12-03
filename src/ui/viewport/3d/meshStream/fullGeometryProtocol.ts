// Message protocol of the geometry worker (pure, three.js without the DOM): a solid and a level of detail in, the attribute arrays of its
// render geometry out, transferred: `full` = `buildTriangleSoupGeometry(solidTriangles(solid))` (creased normals included), `coarse` =
// `buildCoarseGeometry(solid)` (decimated / clustered far tier; no attributes when the solid has none), `mesh` = `buildMeshSolidGeometry`
// of a mesh solid (the per-entity render geometry: crease normals, stored normals; no attributes for another kind).

import type * as THREE from 'three';
import { solidTriangles } from '@core/geometry/solidTriangles';
import type { Entity } from '@core/model/types';
import { buildMeshSolidGeometry, buildTriangleSoupGeometry } from '../entities/meshSolidGeometry';
import { buildCoarseGeometry } from '../componentBatch/componentLodGeometry';

export type StreamedLod = 'full' | 'coarse' | 'mesh';

export interface FullGeometryRequest {
  readonly key: number;
  readonly solid: Entity;
  /** Absent = `full`. */
  readonly lod?: StreamedLod;
}

/**
 * The solid as posted: a mesh's arrays as typed arrays, which the structured clone copies in one block (a plain array of a 330 000-triangle
 * crown took ~0.5 s per message on the main thread). `unpackSolid` restores plain arrays in the worker.
 */
export function packSolid(solid: Entity): Entity {
  if (solid.kind !== 'mesh') return solid;
  const { positions, indices, uvs, normals } = solid.mesh;
  const mesh = {
    ...solid.mesh,
    positions: Float64Array.from(positions),
    indices: Uint32Array.from(indices),
    ...(uvs !== undefined ? { uvs: Float64Array.from(uvs) } : {}),
    ...(normals !== undefined ? { normals: Float64Array.from(normals) } : {}),
  };
  return { ...solid, mesh: mesh as unknown as typeof solid.mesh };
}

/** Inverse of `packSolid` (plain arrays, as the geometry builders expect); a solid already plain is returned as is. */
export function unpackSolid(solid: Entity): Entity {
  if (solid.kind !== 'mesh' || Array.isArray(solid.mesh.positions)) return solid;
  const { positions, indices, uvs, normals } = solid.mesh;
  const mesh = {
    ...solid.mesh,
    positions: Array.from(positions),
    indices: Array.from(indices),
    ...(uvs !== undefined ? { uvs: Array.from(uvs) } : {}),
    ...(normals !== undefined ? { normals: Array.from(normals) } : {}),
  };
  return { ...solid, mesh };
}

/** The geometry of `solid` at `lod`; null when it has none (no triangles, or no coarse tier). */
export function buildStreamedGeometry(solid: Entity, lod: StreamedLod): THREE.BufferGeometry | null {
  if (lod === 'coarse') return buildCoarseGeometry(solid) ?? null;
  if (lod === 'mesh') return solid.kind === 'mesh' ? buildMeshSolidGeometry(solid.mesh) : null;
  return buildTriangleSoupGeometry(solidTriangles(solid));
}

/** Attribute name → (array, item size); empty when the solid has no triangles. */
export interface FullGeometryAnswer {
  readonly key: number;
  readonly attributes: ReadonlyArray<{ readonly name: string; readonly array: Float32Array; readonly itemSize: number }>;
  readonly index: Uint32Array | null;
  /** Bounding sphere (centre x, y, z, radius), computed here so the main thread never walks a large mesh for it; absent when empty. */
  readonly sphere?: readonly [number, number, number, number];
}

export function answerFullGeometry({ key, solid, lod = 'full' }: FullGeometryRequest): {
  readonly answer: FullGeometryAnswer;
  readonly transfer: ArrayBuffer[];
} {
  const geometry = buildStreamedGeometry(unpackSolid(solid), lod);
  if (geometry === null) return { answer: { key, attributes: [], index: null }, transfer: [] };
  const attributes = Object.entries(geometry.attributes).map(([name, attribute]) => ({
    name,
    array: Float32Array.from((attribute as THREE.BufferAttribute).array),
    itemSize: attribute.itemSize,
  }));
  const index = geometry.index === null ? null : Uint32Array.from(geometry.index.array);
  geometry.computeBoundingSphere();
  const bound = geometry.boundingSphere;
  const sphere = bound === null ? undefined : ([bound.center.x, bound.center.y, bound.center.z, bound.radius] as const);
  geometry.dispose();
  const transfer = [
    ...attributes.map(({ array }) => array.buffer as ArrayBuffer),
    ...(index === null ? [] : [index.buffer as ArrayBuffer]),
  ];
  return { answer: { key, attributes, index, ...(sphere === undefined ? {} : { sphere }) }, transfer };
}
