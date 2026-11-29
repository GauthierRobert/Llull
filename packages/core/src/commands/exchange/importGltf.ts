/** import_gltf — glTF 2.0 / GLB to mesh entities, or components + instances for EXT_mesh_gpu_instancing nodes (the reader of `export_gltf`). */

import type { CommandResult, ExecutionContext } from '../types';
import { currentContext } from '../context';
import { defineCommand, z } from '../schema';
import { base64ToUint8Array } from '../../lib/base64';
import { toMetres } from '../../model/units';
import { MAX_IMPORT_BYTES } from '../limits';
import { codedRejection } from '../noop';
import { readGltfFile } from './gltfContainer';
import { openGltf } from './gltfReader';
import { storeTextures } from './gltfTextures';
import { buildImport } from './importBuild';
import { CODEC_REMEDIATION, GLTF_REMEDIATION, GltfError, type GltfCode } from './gltfJson';
import { planGltfScene } from './gltfImportScene';

/** Base64 characters of the largest accepted file. */
const MAX_BASE64_CHARS = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 4;

/**
 * @affects creates one mesh entity per plain mesh primitive (uvs / normals / appearance when the file has them) and one instance entity per instanced TRS (scene
 *   order); one component per instanced mesh; one entity group per named node with >= 2 placements below it (hierarchy keep); light / camera entities for
 *   KHR_lights_punctual lights and perspective cameras; textures in doc.appearance (stored through ctx.imageAssets)
 * @invariant glTF is +Y up / metres: by default the file is rotated into the model's Z-up frame ((x, y, z) -> (x, -z, y), the inverse of export_gltf) and
 *   metres are converted to document units (`scale` overrides that factor; upAxis "z" skips the rotation); a node hierarchy is composed into world transforms
 * @invariant ids are minted by nextId: file ids (extras.llullIds / llullIdRuns) are ignored
 * @invariant identical glTF materials share one appearance; KHR_texture_transform is baked into the stored uvs; v is flipped (llull: image row 0 at v = 1)
 * @invariant a file with no compressed geometry never touches ctx.meshCodec; a compressed one makes exactly ONE decode call
 * @failure bad params / malformed or truncated file / external uri / unsupported required extension / index or accessor out of range / over a limit / no triangle mesh
 *   / compressed file without a mesh codec (GLTF_DECODER_MISSING) or a codec failure (its code) -> no-op, affected:[], error.code GLTF_* (never throws)
 * @failure an image that cannot be stored (no image store, external, over the texture limits) is skipped: factors stay, warning GLTF_TEXTURES_SKIPPED
 */
export const importGltf = defineCommand({
  name: 'import_gltf',
  description:
    'Import a glTF 2.0 file (.glb binary, or .gltf JSON with embedded data: URI buffers) into the document: the reader of export_gltf. Every mesh node of the default ' +
    'scene becomes mesh entities in world space (node hierarchy transforms composed, one entity per triangle primitive, colour from the material baseColorFactor, ' +
    'named after the node). A node with the EXT_mesh_gpu_instancing extension becomes ONE component per glTF mesh (its primitives, in the mesh frame) plus one ' +
    'instance entity per TRANSLATION / ROTATION / SCALE entry (position, Euler XYZ rotation, per-axis scale); an instance that cannot be an instance ' +
    '(mirrored or sheared by its parent transform) is baked as mesh entities, and a zero-scale one is skipped. Materials become entity appearances (identical ' +
    'materials share one): metallicFactor / roughnessFactor, baseColorTexture, metallicRoughnessTexture (roughness = its G channel, metalness = its B channel), normalTexture (+ scale), ' +
    'emissiveFactor / emissiveTexture / KHR_materials_emissive_strength, KHR_materials_transmission, KHR_materials_ior, KHR_materials_clearcoat; KHR_texture_transform ' +
    "(offset, rotation, scale) is baked into the mesh UVs (one transform per material: the first texture's). Embedded PNG / JPEG images (bufferView or data: URI) are stored " +
    'as document textures under the import_texture limits (8192 px side, 1 GiB budget); without an image store, or for an image over the limits / external / TEXCOORD_1, the material factors ' +
    'are kept and the result warns GLTF_TEXTURES_SKIPPED. TEXCOORD_0 and NORMAL become the mesh uvs and normals (normals through the inverse transpose, mirrored with the winding). ' +
    'Quantized accessors (KHR_mesh_quantization: BYTE / SHORT, normalized or not) and sparse accessors are read; EXT_meshopt_compression / KHR_meshopt_compression and KHR_draco_mesh_compression are decoded by the ' +
    'native mesh codec in one call (a compressed file on a host without it refuses GLTF_DECODER_MISSING; a corrupt stream refuses with the codec code, e.g. MESH_CODEC_CORRUPT). ' +
    'hierarchy "keep" (default) makes one entity group (group_entities model) per NAMED glTF node with at least 2 entities below it, in the node\'s subtree order, so a parent group ' +
    'also holds its children\'s entities (groups do not nest in llull: nesting is the member overlap); "flatten" imports no groups. KHR_lights_punctual lights (directional = sun, point, spot) and perspective ' +
    'cameras of nodes become light / camera entities (candela and lux converted with 683 lm/W; orthographic cameras are warned GLTF_OBJECT_SKIPPED). Entity ids are minted fresh; the llullIds extras of ' +
    'export_gltf are ignored. The file is converted into the document frame: glTF is +Y up and metres, so it is rotated to llull Z-up ((x, y, z) -> (x, -z, y)) and scaled ' +
    'from metres to document units (x1000 in a millimetre document); export_gltf writes the exact inverse, so export -> import round-trips and a Blender / three.js file ' +
    'lands upright at real size. Override with scale (metres per file unit -> multiplier) and upAxis "z" for a file already in Z-up. ' +
    'Supported: triangle lists (other primitive modes are counted as skipped), UNSIGNED_BYTE / SHORT / INT indices, strided buffer views. Refused: external buffer URIs ' +
    '(GLTF_EXTERNAL_URI: nothing outside the file is ever read), required extensions outside the list above (GLTF_EXTENSION_REQUIRED), ' +
    'inconsistent accessors or out-of-range indices (GLTF_BAD_ACCESSOR), broken JSON / GLB structure (GLTF_MALFORMED), ' +
    'more than 200000 node expansions, 1000000 instances, 10000 mesh bodies or 2000000 baked triangles (GLTF_LIMIT), and a scene without triangles (GLTF_NO_GEOMETRY). ' +
    'Give exactly one of dataBase64 (the file bytes, GLB or JSON; the CLI fills it from file=<path>) or text (glTF JSON). Returns the created ids in affected ' +
    '(bodies and instances in scene order, then lights / cameras, then groups) and data { meshEntities, instances, components, triangles, skippedPrimitives, skippedInstances } plus, when non-empty, ' +
    'groups, appearances, textures, lights, cameras and warnings [{ code, message }].',
  params: z.object({
    dataBase64: z
      .string()
      .max(MAX_BASE64_CHARS)
      .optional()
      .describe(
        'The file bytes, base64 encoded: a .glb, or a .gltf JSON. Give exactly one of dataBase64 or text. The CLI sets it from file=<path>.',
      ),
    text: z
      .string()
      .max(MAX_IMPORT_BYTES)
      .optional()
      .describe('The glTF 2.0 JSON as text (buffers embedded as base64 data: URIs). Give exactly one of dataBase64 or text.'),
    scale: z
      .number()
      .positive()
      .finite()
      .optional()
      .describe(
        'Multiplier applied to every length of the file. Default: metres to document units (1000 for mm, 1 for m, 39.37 for in); glTF is in metres. Give 1 to keep file numbers.',
      ),
    upAxis: z
      .enum(['y', 'z'])
      .optional()
      .describe(
        'Up axis of the file. "y" (default, the glTF spec) rotates the file into the llull Z-up frame; "z" keeps coordinates as they are.',
      ),
    hierarchy: z
      .enum(['keep', 'flatten'])
      .optional()
      .describe(
        'keep (default): one entity group per named glTF node that has at least 2 entities below it (nesting = member overlap). flatten: no groups, the entities only.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refuse = (code: string, message: string, path = 'dataBase64'): CommandResult =>
      codedRejection(
        doc,
        'import_gltf',
        code,
        message,
        GLTF_REMEDIATION[code as GltfCode] ?? CODEC_REMEDIATION[code] ?? 'see the command description',
        [],
        [path],
      );
    if ((params.text === undefined) === (params.dataBase64 === undefined))
      return refuse('CMD_INVALID_PARAMS', 'give exactly one of dataBase64 or text', 'dataBase64');
    const context: ExecutionContext = ctx ?? currentContext();
    try {
      const bytes = params.dataBase64 === undefined ? null : base64ToUint8Array(params.dataBase64);
      if (params.dataBase64 !== undefined && bytes === null) return refuse('GLTF_MALFORMED', 'dataBase64 is not valid base64');
      const file = readGltfFile(bytes === null ? { text: params.text ?? '' } : { bytes });
      const reader = openGltf(file, context.meshCodec);
      const plan = planGltfScene(reader, {
        scale: params.scale ?? 1 / toMetres(doc, 1),
        hierarchy: params.hierarchy ?? 'keep',
        yUp: params.upAxis !== 'z',
      });
      if (plan.placements.length === 0)
        return refuse('GLTF_NO_GEOMETRY', `the scene holds no triangle mesh (${plan.skippedPrimitives} non-triangle primitive(s) skipped)`);
      const wanted = new Set<string>();
      for (const spec of plan.materials)
        for (const channel of Object.values(spec.appearance))
          if (typeof channel === 'object' && channel !== null && 'texture' in channel && typeof channel.texture === 'string')
            wanted.add(channel.texture);
      const stored = storeTextures(doc, wanted, reader.json, reader.buffers, context.imageAssets);
      return buildImport(doc, plan, stored, 'glTF', 'GLTF_OBJECT_SKIPPED');
    } catch (error) {
      if (error instanceof GltfError) return refuse(error.code, error.message, error.path);
      return refuse('GLTF_MALFORMED', `the file could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
  },
});
