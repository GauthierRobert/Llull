/** export_obj: read-only export of the world-space triangles (document returned unchanged, affected: []). */

import type { CommandResult } from '../types';
import { currentContext } from '../context';
import { exportAssetRefusal } from '../mesh/meshCommon';
import { exportRefusal, report } from '../noop';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { collectExportParts, exportSummary, type ExportPart } from '../../geometry/entityTriangles';
import { facetNormal } from '../../geometry/tessellation';
import { parseHexRgb } from '../../lib/isHexColor';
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

const FALLBACK_COLOR = '#9aa5b1';

/** Lowercase `#rrggbb` of an entity colour (grey when malformed). */
function materialColor(color: string): string {
  const rgb = parseHexRgb(color);
  return rgb === null ? FALLBACK_COLOR : `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** MTL record name of a colour: `m_c8553d`. */
const materialName = (color: string): string => `m_${materialColor(color).slice(1)}`;

/** Wavefront MTL text: one diffuse material per distinct entity colour (`Kd` = the colour, plain `illum 2`). */
function buildMtlText(parts: readonly ExportPart[]): string {
  const colors = [...new Set(parts.filter((part) => part.tris.length > 0).map((part) => materialColor(part.color)))];
  const lines = ['# llull MTL export'];
  for (const color of colors) {
    const [r, g, b] = (parseHexRgb(color) ?? [154, 165, 177]).map((c) => Number((c / 255).toFixed(4)));
    lines.push(`newmtl m_${color.slice(1)}`, `Ka 0 0 0`, `Kd ${r} ${g} ${b}`, `Ks 0.04 0.04 0.04`, `Ns 30`, `d 1`, `illum 2`, '');
  }
  return lines.join('\n');
}

/** Wavefront OBJ text: `mtllib`, then one `o <entity name or id>` object per entity with its `usemtl`, per-facet normals, `f v//vn`. */
function buildObjText(parts: readonly ExportPart[], header: string, mtlName: string, upAxis: ObjUpAxis): string {
  const lines: string[] = [header, `# up axis: ${upAxis.toUpperCase()}`, `mtllib ${mtlName}.mtl`];
  const frame = (v: readonly number[]): string => (upAxis === 'y' ? `${v[0]} ${v[2]} ${-(v[1] ?? 0)}` : v.join(' '));
  let vertexBase = 0;
  let normalBase = 0;
  for (const part of parts) {
    const { tris } = part;
    if (tris.length === 0) continue;
    lines.push(`o ${objObjectName(part)}`, `usemtl ${materialName(part.color)}`);
    for (const tri of tris) {
      for (const vertex of tri) lines.push(`v ${frame(vertex)}`);
    }
    for (const tri of tris) lines.push(`vn ${frame(facetNormal(...tri))}`);
    for (let i = 0; i < tris.length; i++) {
      const vi = vertexBase + i * 3 + 1;
      const ni = normalBase + i + 1;
      lines.push(`f ${vi}//${ni} ${vi + 1}//${ni} ${vi + 2}//${ni}`);
    }
    vertexBase += tris.length * 3;
    normalBase += tris.length;
  }
  return lines.join('\n');
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data.format === 'obj'; data.triangleCount >= 0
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
    'entity colour, referenced by `mtllib <mtlName>.mtl` + `usemtl` in the OBJ; the CLI --save x.obj also writes the sibling x.mtl and points mtllib at it), upAxis. ' +
    'Instance arrays (add_instance_array) are expanded: each member is one object named by its member reference "<arrayId>#<i>" (entityIds may name an array id or such a reference); an expansion over 2000000 triangles or 1000000 members is refused (EXPORT_ARRAY_BUDGET). ' +
    'Each entity is one OBJ object (`o <entity name or id>`) with its colour material. ' +
    'OBJ consumers (Blender, Maya, 3ds Max, three.js) assume Y-up, so the default upAxis "y" rotates llull Z-up into Y-up; pass upAxis "z" to keep the raw document frame. ' +
    'entityIds: omit to export all 3D entities; provide an array to export a subset. ' +
    'units: optional units label embedded in the OBJ comment (defaults to doc units). Does NOT modify the document.',
  params: z.object({
    entityIds: entityIdsField,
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
    const { entityIds, units, upAxis = 'y', mtlName = 'materials' } = params;
    const refused = exportRefusal(doc, 'export_obj', 'obj', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    // One comment line only: a newline in the label would inject arbitrary OBJ records.
    const unitLabel = (units ?? doc.units).replace(/[\r\n\u2028\u2029]+/g, ' ').trim() || doc.units;
    const used = exportTessellation(ctx, params.chordTolerance);
    const { meshAssets } = ctx ?? currentContext();
    const expansion = expandInstanceArrays(doc, entityIds, 'export_obj', meshAssets);
    if (!isExpansion(expansion)) return expansion;
    const collected = collectExportParts(expansion.doc, expansion.entityIds, meshAssets, used);
    const overBudget = budgetRefusal(doc, 'export_obj', used.chordTolerance, collected.overBudget);
    if (overBudget !== null) return overBudget;
    const unreadable = exportAssetRefusal(doc, 'export_obj', collected.unreadable);
    if (unreadable !== null) return unreadable;
    const tris = collected.parts.flatMap((part) => part.tris);
    const triangleCount = tris.length;
    const text = buildObjText(collected.parts, `# llull OBJ export — units: ${unitLabel}`, mtlName, upAxis);
    const mtl = buildMtlText(collected.parts);
    const summary =
      exportSummary('export_obj', 'obj', { ...collected, tris, tessellation: tessellationReport(used, collected) }) +
      arrayExportNote(expansion);
    return report(doc, summary, { format: 'obj', text, mtl, triangleCount, upAxis });
  },
});
