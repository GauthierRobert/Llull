/** A UsdGeomMesh as an indexed triangle mesh in its own frame: polygons fan-triangulated (convex assumed), uvs / normals by interpolation, leftHanded winding flipped. */

import type { RawMesh } from '../bakeBody';
import { UsdError } from './usdaLexer';
import type { StagePrim } from './usdStage';
import type { ValueReader } from './usdValues';

type Interpolation = 'constant' | 'uniform' | 'varying' | 'vertex' | 'faceVarying';

/** A per-point / per-face / per-corner attribute resolved against the mesh topology. */
interface Attribute {
  readonly values: number[];
  readonly size: number;
  readonly interpolation: Interpolation;
  /** Index list (primvar indices), or null. */
  readonly indices: number[] | null;
}

function interpolationOf(prim: StagePrim, name: string, count: number, points: number, corners: number, faces: number): Interpolation {
  const declared = prim.attributes.get(name)?.metadata['interpolation'];
  if (declared === 'constant' || declared === 'uniform' || declared === 'varying' || declared === 'vertex' || declared === 'faceVarying')
    return declared;
  if (count === 1) return 'constant';
  if (count === corners) return 'faceVarying';
  if (count === faces && faces !== points) return 'uniform';
  return 'vertex';
}

function attributeOf(
  prim: StagePrim,
  reader: ValueReader,
  names: readonly string[],
  size: number,
  points: number,
  corners: number,
  faces: number,
): Attribute | null {
  for (const name of names) {
    const values = reader.tuples(prim, name, size);
    if (values === undefined || values.length === 0) continue;
    const indices = reader.numbers(prim, `${name}:indices`) ?? null;
    const count = indices === null ? values.length / size : indices.length;
    return { values, size, interpolation: interpolationOf(prim, name, count, points, corners, faces), indices };
  }
  return null;
}

/** Component `c` of the attribute for point `p`, corner `k` (flat corner number) of face `f`. */
function sample(attribute: Attribute, p: number, k: number, f: number, c: number): number {
  const at =
    attribute.interpolation === 'faceVarying'
      ? k
      : attribute.interpolation === 'uniform'
        ? f
        : attribute.interpolation === 'constant'
          ? 0
          : p;
  const slot = attribute.indices === null ? at : (attribute.indices[at] ?? 0);
  return attribute.values[slot * attribute.size + c] ?? 0;
}

/** The mesh of `prim`, or null when it has no usable faces (`remaining` triangles are left in the import budget; going past it throws USD_LIMIT). */
export function readMesh(prim: StagePrim, reader: ValueReader, budget: { remaining: number }): RawMesh | null {
  const points = reader.tuples(prim, 'points', 3);
  const counts = reader.numbers(prim, 'faceVertexCounts');
  const indices = reader.numbers(prim, 'faceVertexIndices');
  if (points === undefined || counts === undefined || indices === undefined) return null;
  const pointCount = points.length / 3;
  let corners = 0;
  for (const n of counts) {
    if (!Number.isInteger(n) || n < 0) throw new UsdError('USD_MALFORMED', `${prim.path}: faceVertexCounts holds ${n}`);
    corners += n;
  }
  if (corners !== indices.length)
    throw new UsdError(
      'USD_MALFORMED',
      `${prim.path}: faceVertexCounts sum to ${corners} but there are ${indices.length} faceVertexIndices`,
    );
  for (const index of indices)
    if (!Number.isInteger(index) || index < 0 || index >= pointCount)
      throw new UsdError('USD_MALFORMED', `${prim.path}: face vertex index ${index} is outside 0..${pointCount - 1}`);
  const normals = attributeOf(prim, reader, ['normals', 'primvars:normals'], 3, pointCount, corners, counts.length);
  const uvs = attributeOf(prim, reader, ['primvars:st', 'primvars:uv', 'primvars:st0'], 2, pointCount, corners, counts.length);
  const left = reader.string(prim, 'orientation') === 'leftHanded';
  const expand = [normals, uvs].some((a) => a !== null && a.interpolation !== 'vertex' && a.interpolation !== 'varying');
  const positions: number[] = [];
  const outNormals: number[] = [];
  const outUvs: number[] = [];
  const out: number[] = [];
  const emit = (p: number, k: number, f: number): number => {
    if (!expand) return p;
    const at = positions.length / 3;
    positions.push(points[p * 3] ?? 0, points[p * 3 + 1] ?? 0, points[p * 3 + 2] ?? 0);
    if (normals !== null) for (let c = 0; c < 3; c++) outNormals.push(sample(normals, p, k, f, c));
    if (uvs !== null) for (let c = 0; c < 2; c++) outUvs.push(sample(uvs, p, k, f, c));
    return at;
  };
  let corner = 0;
  counts.forEach((n, f) => {
    const face: number[] = [];
    for (let i = 0; i < n; i++) face.push(emit(indices[corner + i] ?? 0, corner + i, f));
    corner += n;
    if (n < 3) return;
    if (left) face.reverse();
    budget.remaining -= n - 2;
    if (budget.remaining < 0) throw new UsdError('USD_LIMIT', 'the meshes hold more triangles than the import limit');
    for (let i = 1; i + 1 < n; i++) out.push(face[0] ?? 0, face[i] ?? 0, face[i + 1] ?? 0);
  });
  if (out.length === 0) return null;
  if (expand) return { positions, indices: out, uvs: uvs === null ? null : outUvs, normals: normals === null ? null : outNormals };
  const vertexValues = (a: Attribute | null, size: number): number[] | null => {
    if (a === null) return null;
    const flat: number[] = [];
    for (let p = 0; p < pointCount; p++) for (let c = 0; c < size; c++) flat.push(sample(a, p, 0, 0, c));
    return flat;
  };
  return { positions: points, indices: out, uvs: vertexValues(uvs, 2), normals: vertexValues(normals, 3) };
}
