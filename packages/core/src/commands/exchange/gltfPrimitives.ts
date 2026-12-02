/** Triangle primitives of one glTF mesh for import_gltf: positions, indices, NORMAL and TEXCOORD_0 (plain, quantized or Draco), with the material's UV transform applied. */

import type { DracoMesh } from '../../geometry/meshCodec';
import type { GltfReader } from './gltfReader';
import { dracoKey } from './gltfCodec';
import { GltfError, type Json, indexOf, listAt, recordAt } from './gltfJson';
import type { MaterialSpec } from './importPlan';
import { isRecord } from '../../lib/isRecord';

/** A primitive read from the file, in the mesh's own frame. */
export interface Primitive {
  /** Index into the plan's material specs, or null (no material). */
  readonly material: number | null;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  /** 2 per vertex, v flipped to llull's image-row-0-at-v=1 convention, or null. */
  readonly uvs: Float64Array | null;
  /** Unit normals, 3 per vertex, or null. */
  readonly normals: Float64Array | null;
}

export interface MeshRead {
  readonly primitives: Primitive[];
  readonly skipped: number;
}

/** Draco attribute `name` as doubles when it has `components` per vertex and `vertexCount` vertices. */
function dracoAttribute(mesh: DracoMesh, name: string, components: number, vertexCount: number | null): Float64Array | null {
  const attribute = mesh.attributes[name];
  if (attribute === undefined || attribute.components !== components) return null;
  if (vertexCount !== null && attribute.values.length !== vertexCount * components) return null;
  return Float64Array.from(attribute.values);
}

/** `uvs` through the glTF texture transform then to llull's v: (u, 1 - v'). */
function convertUvs(uvs: Float64Array, affine: MaterialSpec['uv']): Float64Array {
  const out = new Float64Array(uvs.length);
  for (let i = 0; i < uvs.length; i += 2) {
    const [u, v] = [uvs[i] ?? 0, uvs[i + 1] ?? 0];
    const [a, b, c, d, e, f] = affine ?? [1, 0, 0, 1, 0, 0];
    out[i] = a * u + c * v + e;
    out[i + 1] = 1 - (b * u + d * v + f);
  }
  return out;
}

/** An optional attribute accessor of matching size, or null (a mismatching one is ignored, not an error). */
function optionalAttribute(
  reader: GltfReader,
  attributes: Json,
  name: string,
  type: 'VEC2' | 'VEC3',
  vertexCount: number,
  where: string,
): Float64Array | null {
  if (attributes[name] === undefined) return null;
  const values = reader.accessors.floats(indexOf(attributes[name], reader.accessors.length, `${where} ${name}`), type);
  return values.length === vertexCount * (type === 'VEC2' ? 2 : 3) ? values : null;
}

function readPrimitive(
  reader: GltfReader,
  meshIndex: number,
  p: number,
  primitive: Json,
  specs: readonly MaterialSpec[],
  specOf: readonly number[],
): Primitive | null {
  const where = `meshes[${meshIndex}].primitives[${p}]`;
  const { accessors } = reader;
  const attributes = recordAt(primitive, 'attributes', where) ?? {};
  const draco = reader.decoded.draco.get(dracoKey(meshIndex, p));
  let positions: Float64Array;
  let indices: Uint32Array;
  let normals: Float64Array | null;
  let rawUvs: Float64Array | null;
  if (draco !== undefined) {
    const decoded = dracoAttribute(draco, 'POSITION', 3, null);
    if (decoded === null) throw new GltfError('GLTF_BAD_ACCESSOR', `${where}: the Draco stream has no 3-component POSITION`);
    positions = decoded;
    indices = draco.indices;
    normals = dracoAttribute(draco, 'NORMAL', 3, positions.length / 3);
    rawUvs = dracoAttribute(draco, 'TEXCOORD_0', 2, positions.length / 3);
  } else {
    if (attributes['POSITION'] === undefined) throw new GltfError('GLTF_MALFORMED', `${where} has no POSITION attribute`);
    positions = accessors.floats(indexOf(attributes['POSITION'], accessors.length, `${where} POSITION`), 'VEC3');
    const count = positions.length / 3;
    indices =
      primitive['indices'] === undefined
        ? Uint32Array.from({ length: count }, (_, i) => i)
        : accessors.indices(indexOf(primitive['indices'], accessors.length, `${where}.indices`));
    normals = optionalAttribute(reader, attributes, 'NORMAL', 'VEC3', count, where);
    rawUvs = optionalAttribute(reader, attributes, 'TEXCOORD_0', 'VEC2', count, where);
  }
  const vertexCount = positions.length / 3;
  if (indices.length % 3 !== 0) throw new GltfError('GLTF_BAD_ACCESSOR', `${where} has ${indices.length} indices (not a multiple of 3)`);
  for (const index of indices)
    if (index >= vertexCount) throw new GltfError('GLTF_BAD_ACCESSOR', `${where} index ${index} is outside 0..${vertexCount - 1}`);
  if (indices.length === 0) return null;
  const materialIndex = primitive['material'];
  const spec =
    materialIndex === undefined
      ? -1
      : (specOf[indexOf(materialIndex, listAt(reader.json, 'materials', 'glTF').length, 'primitive.material')] ?? -1);
  const material = spec < 0 ? null : spec;
  const affine = material === null ? null : (specs[material]?.uv ?? null);
  return { material, positions, indices, normals, uvs: rawUvs === null ? null : convertUvs(rawUvs, affine) };
}

/** Triangle primitives of mesh `meshIndex`; other modes are counted as skipped. */
export function readMeshPrimitives(
  reader: GltfReader,
  meshIndex: number,
  specs: readonly MaterialSpec[],
  specOf: readonly number[],
): MeshRead {
  const mesh = listAt(reader.json, 'meshes', 'glTF')[meshIndex];
  if (!isRecord(mesh)) throw new GltfError('GLTF_MALFORMED', `meshes[${meshIndex}] must be an object`);
  const primitives: Primitive[] = [];
  let skipped = 0;
  for (const [p, primitive] of listAt(mesh, 'primitives', `meshes[${meshIndex}]`).entries()) {
    const where = `meshes[${meshIndex}].primitives[${p}]`;
    if (!isRecord(primitive)) throw new GltfError('GLTF_MALFORMED', `${where} must be an object`);
    if (primitive['mode'] !== undefined && primitive['mode'] !== 4) {
      skipped++;
      continue;
    }
    const read = readPrimitive(reader, meshIndex, p, primitive, specs, specOf);
    if (read !== null) primitives.push(read);
  }
  return { primitives, skipped };
}
