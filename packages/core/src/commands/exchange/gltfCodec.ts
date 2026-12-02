/**
 * Compressed geometry of a glTF file (EXT_meshopt_compression bufferViews, KHR_draco_mesh_compression primitives): every request of the file is
 * collected, decoded by ONE `ctx.meshCodec.decode` call, and handed back as decoded bufferViews (read through `GltfAccessors.decodedViews`)
 * and decoded Draco primitives.
 */

import type { DracoMesh, DracoRequest, MeshCodecPort, MeshoptRequest } from '../../geometry/meshCodec';
import type { GltfBuffers } from './gltfContainer';
import { GltfError, type Json, indexOf, listAt, recordAt } from './gltfJson';
import { nonNegative } from './gltfAccessors';
import { isRecord } from '../../lib/isRecord';

/** The ratified name (KHR_) and the earlier one (EXT_) of the same extension. */
const MESHOPT_NAMES = ['KHR_meshopt_compression', 'EXT_meshopt_compression'] as const;
const DRACO = 'KHR_draco_mesh_compression';
/** Draco attributes import_gltf reads. */
const DRACO_SEMANTICS = ['POSITION', 'NORMAL', 'TEXCOORD_0'] as const;

export interface DecodedGeometry {
  /** bufferView index -> its decoded bytes and byte stride. */
  readonly views: ReadonlyMap<number, { readonly bytes: Uint8Array; readonly stride: number }>;
  /** `<mesh>.<primitive>` -> the decoded Draco primitive. */
  readonly draco: ReadonlyMap<string, DracoMesh>;
}

const EMPTY: DecodedGeometry = { views: new Map(), draco: new Map() };

/** Key of the Draco primitive `primitive` of mesh `mesh`. */
export const dracoKey = (mesh: number, primitive: number): string => `${mesh}.${primitive}`;

const MODES = ['ATTRIBUTES', 'TRIANGLES', 'INDICES'] as const;
const FILTERS = ['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL'] as const;

function viewSlice(buffers: GltfBuffers, source: Json, what: string): Uint8Array {
  const bytes = buffers.bytes(indexOf(source['buffer'], Number.MAX_SAFE_INTEGER, `${what}.buffer`));
  const offset = nonNegative(source['byteOffset'], `${what}.byteOffset`);
  const length = nonNegative(source['byteLength'], `${what}.byteLength`, false);
  if (offset + length > bytes.length) throw new GltfError('GLTF_BAD_ACCESSOR', `${what} runs past its buffer`);
  return bytes.subarray(offset, offset + length);
}

/** Decodes every compressed bufferView / primitive of the file (none -> no port call). Without the port a compressed file refuses GLTF_DECODER_MISSING. */
export function decodeCompressed(json: Json, buffers: GltfBuffers, port: MeshCodecPort | null | undefined): DecodedGeometry {
  const meshopt: MeshoptRequest[] = [];
  const viewOf: number[] = [];
  const draco: DracoRequest[] = [];
  const dracoOf: string[] = [];
  const views = listAt(json, 'bufferViews', 'glTF');
  views.forEach((view, v) => {
    const extensions = isRecord(view) ? (recordAt(view, 'extensions', `bufferViews[${v}]`) ?? {}) : {};
    const name = MESHOPT_NAMES.find((n) => extensions[n] !== undefined);
    const ext = name === undefined ? undefined : recordAt(extensions, name, `bufferViews[${v}].extensions`);
    if (ext === undefined) return;
    const what = `bufferViews[${v}].${name}`;
    // KHR_meshopt_compression's COLOR filter only packs vertex colours (COLOR_0), which are never imported: such a view stays undecoded
    if (ext['filter'] === 'COLOR') return;
    const mode = MODES.find((m) => m === ext['mode']);
    const filter = ext['filter'] === undefined ? 'NONE' : FILTERS.find((f) => f === ext['filter']);
    const count = nonNegative(ext['count'], `${what}.count`, false);
    const byteStride = nonNegative(ext['byteStride'], `${what}.byteStride`, false);
    if (mode === undefined || filter === undefined || count < 1 || byteStride < 1)
      throw new GltfError(
        'GLTF_MALFORMED',
        `${what} needs mode ATTRIBUTES / TRIANGLES / INDICES, a known filter, count and byteStride >= 1`,
      );
    meshopt.push({ data: viewSlice(buffers, ext, what), count, byteStride, mode, filter });
    viewOf.push(v);
  });
  listAt(json, 'meshes', 'glTF').forEach((mesh, m) => {
    if (!isRecord(mesh)) return;
    listAt(mesh, 'primitives', `meshes[${m}]`).forEach((primitive, p) => {
      const ext = isRecord(primitive)
        ? recordAt(recordAt(primitive, 'extensions', 'primitive') ?? {}, DRACO, 'primitive.extensions')
        : undefined;
      if (ext === undefined) return;
      const what = `meshes[${m}].primitives[${p}].${DRACO}`;
      const view = views[indexOf(ext['bufferView'], views.length, `${what}.bufferView`)];
      if (!isRecord(view)) throw new GltfError('GLTF_MALFORMED', `${what}.bufferView must be an object`);
      const ids = recordAt(ext, 'attributes', what) ?? {};
      const attributes: Record<string, number> = {};
      for (const semantic of DRACO_SEMANTICS)
        if (ids[semantic] !== undefined) attributes[semantic] = nonNegative(ids[semantic], `${what}.attributes.${semantic}`);
      if (attributes['POSITION'] === undefined) throw new GltfError('GLTF_MALFORMED', `${what} has no POSITION attribute id`);
      draco.push({ data: viewSlice(buffers, view, `bufferViews[${ext['bufferView']}]`), attributes });
      dracoOf.push(dracoKey(m, p));
    });
  });
  if (meshopt.length === 0 && draco.length === 0) return EMPTY;
  if (port === null || port === undefined)
    throw new GltfError(
      'GLTF_DECODER_MISSING',
      `the file holds ${meshopt.length} meshopt bufferView(s) and ${draco.length} Draco primitive(s) but no mesh codec is installed`,
    );
  const outcome = port.decode({ meshopt, draco });
  if (!outcome.ok)
    throw new GltfError(outcome.code, `mesh codec: ${outcome.message}${outcome.index !== undefined ? ` (request ${outcome.index})` : ''}`);
  if (outcome.meshopt.length !== meshopt.length || outcome.draco.length !== draco.length)
    throw new GltfError('NATIVE_PROTOCOL', 'the mesh codec returned a different number of results than requested');
  const decodedViews = new Map<number, { bytes: Uint8Array; stride: number }>();
  meshopt.forEach((request, i) => {
    const bytes = outcome.meshopt[i] ?? new Uint8Array(0);
    if (bytes.length !== request.count * request.byteStride)
      throw new GltfError(
        'NATIVE_PROTOCOL',
        `meshopt result ${i} has ${bytes.length} bytes, expected ${request.count * request.byteStride}`,
      );
    decodedViews.set(viewOf[i] ?? 0, { bytes, stride: request.byteStride });
  });
  const decodedDraco = new Map<string, DracoMesh>();
  dracoOf.forEach((key, i) => {
    const mesh = outcome.draco[i];
    if (mesh !== undefined) decodedDraco.set(key, mesh);
  });
  return { views: decodedViews, draco: decodedDraco };
}
