/** export_obj: read-only export of the world-space triangles (document returned unchanged, affected: []). */

import type { Vec3 } from '../../model/types';
import type { CommandResult } from '../types';
import { currentContext } from '../context';
import { exportAssetRefusal } from '../mesh/meshCommon';
import { exportRefusal, report } from '../noop';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { collectExportParts, exportSummary, type ExportPart } from '../../geometry/entityTriangles';
import { facetNormal } from '../../geometry/tessellation';
import { boxUv } from '../../geometry/finishMaps';
import { buildObjMaterials, type ObjMaterials } from './objMaterials';
import { exportSelection, selectionRefused, useSelectionField } from './exportSelection';
import { arrayExportNote, expandInstanceArrays, isExpansion } from './arrayMembers';
import { budgetRefusal, chordToleranceField, exportTessellation, tessellationReport } from './chordTolerance';

export const entityIdsField = z
  .array(z.string())
  .optional()
  .describe(
    'Array of entity ids to include in the export. Omit (or pass []) to export ALL ' +
      '3D solid entities in the document. 2D and unknown ids are silently skipped. Instance-array ids (every member) and member references ' +
      '"<arrayId>#<i>" (one member) are accepted; each member is written as its own body, and an export over 1,000,000 members (or the triangle ceiling) ' +
      'is refused with EXPORT_ARRAY_BUDGET before anything is built.',
  );

/** Single-token OBJ object name: whitespace and control characters would split or inject records. */
function objObjectName(part: ExportPart): string {
  return (part.name ?? part.id).replace(/[\s\p{Cc}\u2028\u2029]+/gu, '_') || part.id;
}

/** OBJ axis convention: "y" rotates llull Z-up into the Y-up frame OBJ consumers assume, (x, y, z) -> (x, z, -y); "z" keeps the document frame. */
type ObjUpAxis = 'y' | 'z';

/** Wavefront OBJ text: `mtllib`, then one `o <entity name or id>` object per entity with its `usemtl`, per-facet normals, `f v//vn`. */
function buildObjText(parts: readonly ExportPart[], header: string, mtlName: string, upAxis: ObjUpAxis, materials: ObjMaterials): string {
  const lines: string[] = [header, `# up axis: ${upAxis.toUpperCase()}`, `mtllib ${mtlName}.mtl`];
  const frame = (v: readonly number[]): string => (upAxis === 'y' ? `${v[0]} ${v[2]} ${-(v[1] ?? 0)}` : v.join(' '));
  let vertexBase = 0;
  let normalBase = 0;
  let textureBase = 0;
  for (const part of parts) {
    const { tris } = part;
    if (tris.length === 0) continue;
    const surface = materials.surfaceOf(part);
    const textured = surface.textureFile !== undefined;
    lines.push(`o ${objObjectName(part)}`, `usemtl ${surface.name}`);
    for (const tri of tris) {
      for (const vertex of tri) lines.push(`v ${frame(vertex)}`);
    }
    if (textured) {
      const toLocal = materials.localFrame(part);
      for (const tri of tris) {
        const local = tri.map(toLocal) as [Vec3, Vec3, Vec3];
        const normal = facetNormal(...local);
        for (const vertex of local) lines.push(`vt ${boxUv(vertex, normal, surface.uvScale).join(' ')}`);
      }
    }
    for (const tri of tris) lines.push(`vn ${frame(facetNormal(...tri))}`);
    for (let i = 0; i < tris.length; i++) {
      const vi = vertexBase + i * 3 + 1;
      const ni = normalBase + i + 1;
      const corner = (k: number): string => (textured ? `${vi + k}/${textureBase + i * 3 + k + 1}/${ni}` : `${vi + k}//${ni}`);
      lines.push(`f ${corner(0)} ${corner(1)} ${corner(2)}`);
    }
    vertexBase += tris.length * 3;
    if (textured) textureBase += tris.length * 3;
    normalBase += tris.length;
  }
  return lines.join('\n');
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data.format === 'obj'; data.triangleCount >= 0
 * @invariant materials: Kd = appearance base colour, else document material colour, else entity colour; a base-colour texture is `map_Kd` + box-projected `vt` records, its file in data.textureFiles [{ fileName, base64 }] (the CLI --save x.obj writes them beside it); data.warnings when a texture is unreadable here
 * @invariant data.text is valid Wavefront OBJ with v/vn/f records, `mtllib <mtlName>.mtl` and one `usemtl` per object; data.mtl is the matching MTL
 *   (one material per distinct entity colour, Kd = the colour)
 * @invariant upAxis "y" (default): vertices and normals are rotated (x, y, z) -> (x, z, -y) so Y-up consumers show the model upright; "z" keeps the document frame; lengths stay in document units
 * @invariant kernel-optional: with an exact kernel honouring tessellation options, a body that keeps its exact recipe is re-tessellated at `chordTolerance` (default 0.1 document units, 0.5 rad), else its stored display mesh is exported; the summary says which path
 * @invariant instance arrays: every member (or the arrays / `<arrayId>#<i>` members named in entityIds) is its own `o` object
 * @failure instance-array members over 2000000 triangles or 1000000 members -> EXPORT_ARRAY_BUDGET, nothing written
 * @failure 2D-only or unknown entities silently skipped; empty → triangleCount:0
 * @failure never throws for user error
 */
export const exportObj = defineCommand({
  name: 'export_obj',
  annotations: { kernelOptional: true, readOnly: true },
  description:
    'Export the document (or a subset of entities) to Wavefront OBJ text format. ' +
    'Produces a triangle tessellation in world space for every exportable 3D solid entity. ' +
    '2D shape entities are silently skipped. Revolution and instance entities are fully expanded. ' +
    'Returns the UNCHANGED document, affected:[], and a data object with: ' +
    '  format ("obj"), triangleCount, text (the full OBJ string with v/vn/f records), mtl (the MTL material library text: one material per distinct ' +
    'entity colour, referenced by `mtllib <mtlName>.mtl` + `usemtl` in the OBJ; the CLI --save x.obj also writes the sibling x.mtl and points mtllib at it), upAxis, ' +
    'and, when a surface has a base-colour texture (set_material_appearance / apply_appearance), textureFiles [{ fileName, base64 }] (the images `map_Kd` names, saved beside the OBJ; the OBJ then carries box-projected vt records) and warnings. ' +
    'The diffuse colour (Kd) is the appearance base colour, else the document material colour, else the entity colour. ' +
    'Instance arrays (add_instance_array) are expanded: each member is one object named by its member reference "<arrayId>#<i>" (entityIds may name an array id or such a reference); an expansion over 2000000 triangles or 1000000 members is refused (EXPORT_ARRAY_BUDGET). ' +
    'Each entity is one OBJ object (`o <entity name or id>`) with its colour material. ' +
    'OBJ consumers (Blender, Maya, 3ds Max, three.js) assume Y-up, so the default upAxis "y" rotates llull Z-up into Y-up; pass upAxis "z" to keep the raw document frame. ' +
    'entityIds: omit to export all 3D entities; provide an array to export a subset. ' +
    'units: optional units label embedded in the OBJ comment (defaults to doc units). Does NOT modify the document.',
  params: z.object({
    entityIds: entityIdsField,
    useSelection: useSelectionField,
    confirmExportControlled,
    chordTolerance: chordToleranceField,
    upAxis: z
      .enum(['y', 'z'])
      .optional()
      .describe(
        'Up axis of the OBJ. "y" (default): rotate the document\'s Z-up frame to Y-up, (x, y, z) -> (x, z, -y), as Blender / Maya / three.js expect. "z": keep the document frame.',
      ),
    mtlName: z
      .string()
      .regex(/^[A-Za-z0-9_.-]+$/)
      .optional()
      .describe(
        'Base name of the MTL file the OBJ references (`mtllib <mtlName>.mtl`). Default "materials". The CLI --save x.obj overrides it with x.',
      ),
    units: z
      .string()
      .optional()
      .describe(
        'Units label to embed in the OBJ comment header (e.g. "mm", "cm", "in"). ' +
          'Defaults to the document units setting. Informational only — OBJ has no unit standard.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { units, upAxis = 'y', mtlName = 'materials' } = params;
    const refused = exportRefusal(doc, 'export_obj', 'obj', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const chosen = exportSelection(doc, 'export_obj', params.entityIds, params.useSelection, '3d', 'entityIds');
    if (selectionRefused(chosen)) return chosen;
    // One comment line only: a newline in the label would inject arbitrary OBJ records.
    const unitLabel = (units ?? doc.units).replace(/[\r\n\u2028\u2029]+/g, ' ').trim() || doc.units;
    const used = exportTessellation(ctx, params.chordTolerance);
    const { meshAssets } = ctx ?? currentContext();
    const expansion = expandInstanceArrays(doc, chosen.ids, 'export_obj', meshAssets);
    if (!isExpansion(expansion)) return expansion;
    const collected = collectExportParts(expansion.doc, expansion.entityIds, meshAssets, used);
    const overBudget = budgetRefusal(doc, 'export_obj', used.chordTolerance, collected.overBudget);
    if (overBudget !== null) return overBudget;
    const unreadable = exportAssetRefusal(doc, 'export_obj', collected.unreadable);
    if (unreadable !== null) return unreadable;
    const tris = collected.parts.flatMap((part) => part.tris);
    const triangleCount = tris.length;
    const materials = buildObjMaterials(expansion.doc, collected.parts, mtlName, (ctx ?? currentContext()).imageAssets);
    const text = buildObjText(collected.parts, `# llull OBJ export — units: ${unitLabel}`, mtlName, upAxis, materials);
    const { mtl, textureFiles } = materials;
    const summary =
      exportSummary('export_obj', 'obj', { ...collected, tris, tessellation: tessellationReport(used, collected) }) +
      arrayExportNote(expansion) +
      (textureFiles.length > 0 ? ` ${textureFiles.length} texture file(s) (map_Kd).` : '') +
      materials.warnings.map((warning) => ` Warning: ${warning}.`).join('');
    return report(doc, summary, {
      format: 'obj',
      text,
      mtl,
      triangleCount,
      upAxis,
      ...(textureFiles.length > 0 ? { textureFiles } : {}),
      ...(materials.warnings.length > 0 ? { warnings: materials.warnings } : {}),
    });
  },
});
