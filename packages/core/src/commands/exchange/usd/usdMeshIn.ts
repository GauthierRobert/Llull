/** A UsdGeomMesh as an indexed triangle mesh in its own frame: polygons triangulated in their best-fit plane (convex fanned, concave ear-clipped), uvs / normals by interpolation, leftHanded winding flipped. */

import type { RawMesh } from '../bakeBody';
import { UsdError } from './usdaLexer';
import { triangulateFace } from './usdFaceTriangles';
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
  let degenerate = 0;
  let fanned = 0;
  let fannedLarge = 0;
  counts.forEach((n, f) => {
    const start = corner;
    corner += n;
    if (n < 3) return;
    const coords: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = indices[start + i] ?? 0;
      coords.push(points[p * 3] ?? 0, points[p * 3 + 1] ?? 0, points[p * 3 + 2] ?? 0);
    }
    const split = triangulateFace(coords, n);
    if (split.kind === 'degenerate') {
      degenerate++;
      return;
    }
    if (split.kind === 'fan') fanned++;
    else if (split.kind === 'fan-large') fannedLarge++;
    budget.remaining -= split.triangles.length;
    if (budget.remaining < 0) throw new UsdError('USD_LIMIT', 'the meshes hold more triangles than the import limit');
    const face: number[] = [];
    for (let i = 0; i < n; i++) face.push(emit(indices[start + i] ?? 0, start + i, f));
    for (const [a, b, c] of split.triangles) {
      if (left) out.push(face[a] ?? 0, face[c] ?? 0, face[b] ?? 0);
      else out.push(face[a] ?? 0, face[b] ?? 0, face[c] ?? 0);
    }
  });
  if (degenerate > 0)
    reader.warn(
      'USD_DEGENERATE_FACE',
      `${prim.path}: ${degenerate} polygon face(s) with no area (collinear or repeated points) were skipped`,
    );
  if (fanned > 0)
    reader.warn(
      'USD_FACE_FAN_FALLBACK',
      `${prim.path}: ${fanned} polygon face(s) with no net area or self-intersecting could not be ear-clipped and were fan-triangulated`,
    );
  if (fannedLarge > 0)
    reader.warn(
      'USD_FACE_FAN_LARGE',
      `${prim.path}: ${fannedLarge} concave polygon face(s) with more than 512 corners were fan-triangulated (not ear-clipped)`,
    );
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
