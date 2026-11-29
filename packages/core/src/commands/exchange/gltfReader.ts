/** An opened glTF file for import_gltf: its buffers, its accessors, and the compressed geometry decoded once through the mesh codec port. */

import type { MeshCodecPort } from '../../geometry/meshCodec';
import { GltfAccessors } from './gltfAccessors';
import { type DecodedGeometry, decodeCompressed } from './gltfCodec';
import { GltfBuffers, type GltfFile } from './gltfContainer';
import type { Json } from './gltfJson';

export interface GltfReader {
  readonly json: Json;
  readonly buffers: GltfBuffers;
  readonly accessors: GltfAccessors;
  readonly decoded: DecodedGeometry;
}

/** Opens `file`; a compressed file needs `codec` (GLTF_DECODER_MISSING without it). */
export function openGltf(file: GltfFile, codec: MeshCodecPort | null | undefined): GltfReader {
  const buffers = new GltfBuffers(file.json, file.bin);
  const accessors = new GltfAccessors(file.json, buffers);
  const decoded = decodeCompressed(file.json, buffers, codec);
  for (const [view, data] of decoded.views) accessors.decodedViews.set(view, data);
  return { json: file.json, buffers, accessors, decoded };
}
