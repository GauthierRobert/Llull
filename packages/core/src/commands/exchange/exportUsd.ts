/**
 * export_usd: read-only USD export (usda text, or a usdz package). Scene layout: ./usd/usdSceneOut.ts; materials: ./usd/usdMaterialsOut.ts.
 */

import type { CommandResult } from '../types';
import { currentContext } from '../context';
import { exportAssetRefusal } from '../mesh/meshCommon';
import { codedRejection, exportRefusal, report } from '../noop';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { uint8ArrayToBase64 } from '../../lib/base64';
import { zipStore } from '../../lib/zip';
import { collectExportParts, withFullResolution } from '../../geometry/entityTriangles';
import { MAX_GLTF_INSTANCES } from '../limits';
import { liveMemberCount } from '../../model/instanceArray';
import { entityIdsField } from './exportFormats';
import { buildUsdLayer } from './usd/usdLayer';
import { UsdMaterials } from './usd/usdMaterialsOut';
import { MATERIALS_PATH } from './usd/usdSceneOut';

const encoder = new TextEncoder();

/** Name of the root layer inside a usdz package. */
const ROOT_LAYER = 'scene.usda';

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant the output is deterministic: document order, sanitized + deduplicated prim names, fixed zip timestamps, no clock
 * @invariant /Root is the defaultPrim; metersPerUnit = size of one document unit; upAxis Z (no axis conversion); components are instanceable prototypes under /Root/Prototypes
 * @invariant usdz = uncompressed zip, every file 64-byte aligned, root layer first, textures under textures/<sha256>.<ext>
 * @failure 2D / curve entities are skipped (counted in data.skippedEntities); more than MAX_GLTF_INSTANCES instances -> USD_LIMIT; an unreadable mesh asset -> its refusal
 * @failure the document uses ITAR / EAR material records -> MAT_EXPORT_CONTROLLED, nothing exported
 */
export const exportUsd = defineCommand({
  name: 'export_usd',
  annotations: { readOnly: true },
  description:
    'Export the document (or a subset of entities) to USD: a .usda text layer (data.text) or a .usdz package (data.base64). The layer is Z-up with metersPerUnit set from ' +
    'the document units and defaultPrim /Root. One Xform per exported entity (named after the entity name or id; position / Euler rotation / scale as xformOps; its mesh as a ' +
    'child Mesh "geom" with points, faceVertexCounts / Indices, normals and primvars:st when the mesh has them, displayColor); entities of a group (group_entities) hang under an Xform ' +
    'named after the group. Components are written ONCE as instanceable prototypes under /Root/Prototypes; every instance entity is an Xform with instanceable = true that references its prototype, and every ' +
    'instance array is a PointInstancer (positions, orientations as quath + quatf, scales, protoIndices) over its prototype. Materials are UsdPreviewSurface under /Root/Materials: base colour, ' +
    'metallic, roughness, emissive colour x strength, normal, opacity (1 - transmission), ior and clearcoat from the document material and the entity appearance, with ' +
    'UsdUVTexture shaders (reading primvars:st) for image channels; transmission and emissionStrength also travel as custom llull: attributes so import_usd restores them. ' +
    'In a usdz package the textures are packed (textures/<sha256>.<png|jpg>, read from the image asset store; one that is missing keeps its factor only and is listed in data.warnings); ' +
    'in usda they are referenced by those relative paths and listed in data.textureFiles. Lights become UsdLux (sun = DistantLight, point = SphereLight, spot = SphereLight + ShapingAPI, ' +
    'area = RectLight; intensity keeps the llull units) and cameras UsdGeomCamera (focalLength / apertures in mm, fStop 0 = pinhole). Not exported: 2D shapes, curves, decals, per-face colours. ' +
    'Returns the UNCHANGED document, affected:[], and data { format, triangleCount, entityCount, instanceCount, instanceArrayCount, prototypeCount, materialCount, lightCount, cameraCount, skippedEntities, warnings, ' +
    'text | base64, textureFiles }.',
  params: z.object({
    entityIds: entityIdsField,
    confirmExportControlled,
    format: z
      .enum(['usda', 'usdz'])
      .optional()
      .describe(
        'usda (default): the layer as text in data.text, textures only referenced. usdz: a package (uncompressed zip, 64-byte aligned) with the layer and its textures, base64 in data.base64.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const context = ctx ?? currentContext();
    const { entityIds, format = 'usda' } = params;
    const refused = exportRefusal(doc, 'export_usd', 'usd', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const collected = collectExportParts(doc, entityIds, context.meshAssets);
    const unreadable = exportAssetRefusal(doc, 'export_usd', collected.unreadable);
    if (unreadable !== null) return unreadable;
    const ids = entityIds !== undefined && entityIds.length > 0 ? entityIds.filter((id) => doc.entities[id] !== undefined) : doc.order;
    const sceneDoc = withFullResolution(doc, ids, context.meshAssets);
    const wholeDocument = entityIds === undefined || entityIds.length === 0;
    const placed =
      ids.filter((id) => sceneDoc.entities[id]?.kind === 'instance').length +
      (wholeDocument ? Object.values(doc.instanceArrays ?? {}).reduce((sum, array) => sum + liveMemberCount(array), 0) : 0);
    if (placed > MAX_GLTF_INSTANCES)
      return codedRejection(
        doc,
        'export_usd',
        'USD_LIMIT',
        `${placed} instances exceed the limit of ${MAX_GLTF_INSTANCES}`,
        'export a subset with entityIds, or split the document',
        [],
        ['entityIds'],
      );
    const materials = new UsdMaterials(sceneDoc, context.imageAssets, MATERIALS_PATH);
    materials.packed = format === 'usdz';
    const { text, scene } = buildUsdLayer(sceneDoc, ids, wholeDocument, materials);
    const files = [...materials.textureFiles.values()].sort((a, b) => a.path.localeCompare(b.path));
    const { counts } = scene;
    const data = {
      format,
      triangleCount: counts.triangles,
      entityCount: counts.entities,
      instanceCount: counts.instances + counts.arrayInstances,
      instanceArrayCount: counts.instanceArrays,
      prototypeCount: counts.prototypes,
      materialCount: materials.count,
      lightCount: counts.lights,
      cameraCount: counts.cameras,
      skippedEntities: counts.skipped + collected.skipped2D,
      warnings: materials.warnings,
    };
    const summary =
      `export_usd: ${counts.triangles} triangle${counts.triangles === 1 ? '' : 's'}, ${counts.entities} entit${counts.entities === 1 ? 'y' : 'ies'}, ` +
      `${data.instanceCount} instance${data.instanceCount === 1 ? '' : 's'} of ${counts.prototypes} prototype${counts.prototypes === 1 ? '' : 's'}, ` +
      `${materials.count} material${materials.count === 1 ? '' : 's'} exported (format=${format}).` +
      materials.warnings.map((warning) => ` Warning: ${warning}.`).join('');
    if (format === 'usda')
      return report(doc, summary, { ...data, text, textureFiles: files.map((file) => ({ path: file.path, key: file.key })) });
    const entries = [
      { name: ROOT_LAYER, data: encoder.encode(text) },
      ...files.flatMap((file) => (file.bytes === null ? [] : [{ name: file.path, data: file.bytes }])),
    ];
    return report(doc, summary, { ...data, base64: uint8ArrayToBase64(zipStore(entries, 64)) });
  },
});
