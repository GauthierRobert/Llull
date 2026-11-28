/** A mesh baked through a 4x4 matrix into a `PlannedBody` (importers): positions and normals transformed, winding flipped (with mirrored normals) when the matrix mirrors. */

import { appendAll } from '../../lib/appendAll';
import type { PlannedBody } from './importPlan';
import { type Mat4, determinant3, transformNormal, transformPoint } from './gltfMath';

export interface RawMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly uvs: ArrayLike<number> | null;
  readonly normals: ArrayLike<number> | null;
}

/** `refuse(name)` is called when the transform overflows the coordinates (the caller throws its own coded error). */
export function bakeBody(
  name: string,
  mesh: RawMesh,
  color: string,
  material: number | null,
  m: Mat4,
  refuse: (name: string) => never,
): PlannedBody {
  const positions: number[] = [];
  for (let i = 0; i + 2 < mesh.positions.length; i += 3)
    appendAll(positions, transformPoint(m, mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, mesh.positions[i + 2] ?? 0));
  if (!positions.every(Number.isFinite)) refuse(name);
  const indices = Array.from(mesh.indices);
  if (determinant3(m) < 0)
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const [b, c] = [indices[i + 1] ?? 0, indices[i + 2] ?? 0];
      indices[i + 1] = c;
      indices[i + 2] = b;
    }
  const normals: number[] = [];
  if (mesh.normals !== null)
    for (let i = 0; i + 2 < mesh.normals.length; i += 3)
      appendAll(normals, transformNormal(m, mesh.normals[i] ?? 0, mesh.normals[i + 1] ?? 0, mesh.normals[i + 2] ?? 0));
  const finiteUvs = mesh.uvs !== null ? Array.from(mesh.uvs) : null;
  const uvs = finiteUvs !== null && finiteUvs.every(Number.isFinite) ? finiteUvs : null;
  return {
    name,
    color,
    positions,
    indices,
    material,
    ...(uvs !== null ? { uvs } : {}),
    ...(mesh.normals !== null && normals.every(Number.isFinite) ? { normals } : {}),
  };
}
