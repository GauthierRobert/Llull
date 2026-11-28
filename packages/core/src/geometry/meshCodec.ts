/**
 * Mesh codec port (RV1 RV-M6, wire contract RV1 §5d): decodes the compressed geometry of a glTF file in native code (`llull-compute
 * meshcodec`, Draco via `draco-core`, meshopt via a pure Rust decoder). `import_gltf` batches every compressed buffer view / primitive of one
 * file into ONE call (one process spawn). A pure function of its inputs: the same bytes decode to the same values on every host.
 */

/** One EXT_meshopt_compression buffer view: decoded to `count * byteStride` bytes in the layout the buffer view declares, filter applied. */
export interface MeshoptRequest {
  readonly data: Uint8Array;
  readonly count: number;
  readonly byteStride: number;
  readonly mode: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
  readonly filter: 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL';
}

/** One KHR_draco_mesh_compression primitive: its compressed bytes and glTF attribute semantic -> Draco unique attribute id. */
export interface DracoRequest {
  readonly data: Uint8Array;
  readonly attributes: Readonly<Record<string, number>>;
}

/** A decoded Draco primitive: triangle indices and each requested attribute as floats (dequantized), `components` per vertex. */
export interface DracoMesh {
  readonly indices: Uint32Array;
  readonly attributes: Readonly<Record<string, { readonly components: number; readonly values: Float32Array }>>;
}

export interface MeshCodecRequest {
  readonly meshopt: readonly MeshoptRequest[];
  readonly draco: readonly DracoRequest[];
}

/** Outputs in request order. `code` on failure: MESH_CODEC_CORRUPT (bad stream), MESH_CODEC_LIMIT, NATIVE_PROTOCOL. */
export type MeshCodecOutcome =
  | { readonly ok: true; readonly meshopt: readonly Uint8Array[]; readonly draco: readonly DracoMesh[] }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly index?: number };

export interface MeshCodecPort {
  decode(request: MeshCodecRequest): MeshCodecOutcome;
}

let installed: MeshCodecPort | null = null;

/** Install (or with null, remove) the process mesh codec (`ctx.meshCodec` of the default context). Composition roots / hosts only. */
export function setMeshCodecPort(port: MeshCodecPort | null): void {
  installed = port;
}

/** The installed native mesh codec, or null (`import_gltf` of a compressed file then refuses with GLTF_DECODER_MISSING). */
export function getMeshCodecPort(): MeshCodecPort | null {
  return installed;
}
