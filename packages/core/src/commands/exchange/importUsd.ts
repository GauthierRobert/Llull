/** import_usd — usda text or a usdz package to mesh entities, components + instances, appearances, lights and cameras (the reader of `export_usd`). */

import { MM_PER_UNIT } from '../../model/units';
import type { CommandResult, ExecutionContext } from '../types';
import { currentContext } from '../context';
import { defineCommand, z } from '../schema';
import { base64ToUint8Array } from '../../lib/base64';
import { MAX_GLTF_DEPTH, MAX_GLTF_NODES, MAX_IMPORT_BYTES } from '../limits';
import { codedRejection } from '../noop';
import { type ImageSource, storeImages } from './exchangeTextures';
import { buildImport } from './importBuild';
import type { ScenePlan } from './importPlan';
import { parseUsda } from './usd/usdaParser';
import { UsdError } from './usd/usdaLexer';
import { USD_REMEDIATION } from './usd/usdCodes';
import { planUsdScene } from './usd/usdImportScene';
import { packagePath, readUsdSource } from './usd/usdPackage';
import { Stage } from './usd/usdStage';
import { ValueReader } from './usd/usdValues';

/** Base64 characters of the largest accepted file. */
const MAX_BASE64_CHARS = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 4;

/** The images the plan's materials reference, as sources for `storeImages` (package files, else the reason they cannot be read). */
function imageSources(plan: ScenePlan, files: ReadonlyMap<string, Uint8Array>, packaged: boolean): ImageSource[] {
  const placeholders = new Set<string>();
  for (const spec of plan.materials)
    for (const channel of Object.values(spec.appearance))
      if (typeof channel === 'object' && channel !== null && 'texture' in channel && typeof channel.texture === 'string')
        placeholders.add(channel.texture);
  return [...placeholders].map((placeholder): ImageSource => {
    const at = placeholder.lastIndexOf('|');
    const path = packagePath(placeholder.slice(0, at));
    const bytes = files.get(path);
    const base =
      path
        .split('/')
        .pop()
        ?.replace(/\.[^.]*$/, '') ?? 'image';
    return {
      placeholder,
      space: placeholder.slice(at + 1) === 'linear' ? 'linear' : 'srgb',
      name: base === '' ? 'usd image' : base,
      bytes:
        bytes ??
        (packaged ? `'${path}' is not in the usdz package` : `'${path}' is an external file: only a usdz package embeds its textures`),
    };
  });
}

/**
 * @affects creates mesh entities (uvs / normals / appearance when the file has them), instance entities of components (one per prototype prim; instanceable references),
 *   instance arrays in doc.instanceArrays (PointInstancer points: one packed array per prototype and scale; not entities, not in affected), one entity group per named prim with >= 2 placements below it (hierarchy keep), light / camera entities, textures in doc.appearance (usdz images)
 * @invariant coordinates are kept as in the file apart from the length unit (metersPerUnit -> document units, times `scale`); no axis conversion; ids are minted by nextId
 * @invariant timeSamples are not imported: the first sample is read with a USD_TIME_SAMPLES_IGNORED warning; no file other than the given one is ever read
 * @failure bad params / malformed text / a binary crate (USD_BINARY_UNSUPPORTED) / a reference to another file (USD_EXTERNAL_REFERENCE) / over a limit (USD_LIMIT) / no mesh (USD_NO_GEOMETRY)
 *   -> no-op, affected:[], error.code USD_* (never throws)
 */
export const importUsd = defineCommand({
  name: 'import_usd',
  description:
    'Import USD into the document: the reader of export_usd. Give a text .usda layer (text, or its bytes as dataBase64) or a .usdz package (dataBase64; its root layer must be usda and its PNG / JPEG textures are read). ' +
    'A binary crate (.usdc, magic PXR-USDC, also inside a usdz) is refused USD_BINARY_UNSUPPORTED: convert with `usdcat in.usdc -o out.usda`. Reads the default prim (else every root prim): Xform / Scope hierarchies ' +
    'with xformOps (translate, scale, rotateX/Y/Z/XYZ.., orient, transform) composed, Mesh prims (polygons triangulated in their best-fit plane: convex faces fanned, concave ones and ones with collinear runs ear-clipped, a zero-area face skipped with USD_DEGENERATE_FACE, a self-intersecting / no-net-area one fanned with USD_FACE_FAN_FALLBACK, a concave one over 512 corners fanned with USD_FACE_FAN_LARGE; normals and primvars:st per vertex, per face or per corner; ' +
    'leftHanded flipped; displayColor) baked to world-space mesh entities, UsdPreviewSurface materials bound with material:binding as entity appearances (diffuseColor, metallic, roughness, emissiveColor, normal, opacity, ior, clearcoat; ' +
    'UsdUVTexture images from the usdz, the texture channel connected to roughness / metalness kept), instanceable references to a prim of the same layer (the prototype becomes ONE component, each instance an instance entity), ' +
    'PointInstancer points as instance arrays (one packed array per prototype and scale, array name = prim name, positions / orientations / scales kept; points in invisibleIds skipped; a point whose placement is mirrored or sheared becomes baked meshes, and scale variants beyond 64 per instancer become instance entities), UsdLux lights (DistantLight = sun, SphereLight = point / spot with ShapingAPI, RectLight / DiskLight = area) and perspective cameras. ' +
    'Prims with visibility invisible or active = false are skipped (this is how export_usd hides its /Root/Prototypes). hierarchy "keep" (default) makes an entity group (group_entities model) per named prim with at least 2 entities below it ' +
    '(the default prim itself excluded when it holds everything); "flatten" imports no groups. Lengths are converted from the layer metersPerUnit to the document units (no metersPerUnit: unchanged), then multiplied by scale; ' +
    'a Y-up layer is NOT rotated (warning USD_UP_AXIS_Y). Animation (timeSamples) is not imported: the first sample is used and USD_TIME_SAMPLES_IGNORED warns; variants are skipped. Refused: references, payloads or subLayers to ' +
    'other files (USD_EXTERNAL_REFERENCE: nothing outside the given file is read), broken text (USD_MALFORMED), more than 200000 prims, 10000 mesh bodies, 1000000 instances or 2000000 triangles (USD_LIMIT), a stage without a visible mesh (USD_NO_GEOMETRY). ' +
    'Textures need an image store (else the factors stay and USD_TEXTURES_SKIPPED warns); a plain .usda cannot carry them. Returns the created ids in affected (entities in scene order, lights / cameras, then groups) and data { meshEntities, instances, components, triangles, ' +
    'skippedPrimitives, skippedInstances } plus, when non-empty, instanceArrays (ids) and arrayInstances (member count; arrays are not in affected), groups, appearances, textures, lights, cameras and warnings [{ code, message }].',
  params: z.object({
    dataBase64: z
      .string()
      .max(MAX_BASE64_CHARS)
      .optional()
      .describe(
        'The file bytes, base64 encoded: a .usda (UTF-8 text) or a .usdz. Give exactly one of dataBase64 or text. The CLI sets it from file=<path>.',
      ),
    text: z
      .string()
      .max(MAX_IMPORT_BYTES)
      .optional()
      .describe('The usda layer as text (starts with "#usda 1.0"). Give exactly one of dataBase64 or text.'),
    scale: z
      .number()
      .positive()
      .finite()
      .optional()
      .describe('Extra multiplier applied to every length after the metersPerUnit conversion (default 1).'),
    hierarchy: z
      .enum(['keep', 'flatten'])
      .optional()
      .describe('keep (default): one entity group per named prim with at least 2 entities below it. flatten: the entities only.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refuse = (code: string, message: string, path = 'dataBase64'): CommandResult =>
      codedRejection(doc, 'import_usd', code, message, USD_REMEDIATION[code] ?? 'see the command description', [], [path]);
    if ((params.text === undefined) === (params.dataBase64 === undefined))
      return refuse('CMD_INVALID_PARAMS', 'give exactly one of dataBase64 or text', 'dataBase64');
    const context: ExecutionContext = ctx ?? currentContext();
    try {
      const bytes = params.dataBase64 === undefined ? null : base64ToUint8Array(params.dataBase64);
      if (params.dataBase64 !== undefined && bytes === null) return refuse('USD_MALFORMED', 'dataBase64 is not valid base64');
      const source = readUsdSource(bytes === null ? { text: params.text ?? '' } : { bytes });
      const layer = parseUsda(source.text, { maxPrims: MAX_GLTF_NODES, maxDepth: MAX_GLTF_DEPTH });
      const stage = new Stage(layer);
      const reader = new ValueReader();
      const mpu = stage.metadata['metersPerUnit'];
      const docMetres = MM_PER_UNIT[doc.units] / 1000;
      const unitFactor = typeof mpu === 'number' && Number.isFinite(mpu) && mpu > 0 ? mpu / docMetres : 1;
      if (stage.metadata['upAxis'] === 'Y')
        reader.warn('USD_UP_AXIS_Y', 'the layer is Y-up: coordinates are imported unchanged (llull is Z-up); rotate the result if needed');
      const plan = planUsdScene(stage, reader, { scale: unitFactor * (params.scale ?? 1), hierarchy: params.hierarchy ?? 'keep' });
      if (plan.placements.length === 0 && (plan.arrays ?? []).length === 0)
        return refuse('USD_NO_GEOMETRY', `the stage holds no visible mesh (${plan.skippedPrimitives} unusable prim(s) skipped)`);
      const stored = storeImages(doc, imageSources(plan, source.files, source.packaged), context.imageAssets, 'USD_TEXTURES_SKIPPED');
      const full: ScenePlan = {
        ...plan,
        warnings: [
          ...plan.warnings,
          ...reader.warnings,
          ...layer.skipped.map((what) => ({ code: 'USD_VARIANT_SKIPPED', message: `${what}: variants are not imported` })),
        ],
      };
      return buildImport(doc, full, stored, 'USD', 'USD_OBJECT_SKIPPED');
    } catch (error) {
      if (error instanceof UsdError) return refuse(error.code, error.message);
      return refuse('USD_MALFORMED', `the file could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
  },
});
