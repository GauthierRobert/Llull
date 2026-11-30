/** export_stl: read-only serialisation to STL (document returned unchanged, output in `data`). */

import type { Vec3 } from '../../model/types';
import { exportRefusal, report } from '../noop';
import type { CommandResult } from '../types';
import { currentContext } from '../context';
import { exportAssetRefusal } from '../mesh/meshCommon';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { uint8ArrayToBase64 } from '../../lib/base64';
import { collectExportParts, exportSummary, type ExportPart } from '../../geometry/entityTriangles';
import type { Triangle } from '../../geometry/triangles';
import { facetNormal } from '../../geometry/tessellation';
import { exportSelection, selectionRefused, useSelectionField } from './exportSelection';
import { arrayExportNote, expandInstanceArrays, isExpansion } from './arrayMembers';
import { budgetRefusal, chordToleranceField, exportTessellation, tessellationReport } from './chordTolerance';

const formatVec3 = (v: Vec3): string => v.join(' ');

export function buildAsciiStl(tris: Triangle[], solidName: string): string {
  return asciiSolidBlock(tris, solidName).join('\n');
}

/** One `solid <name>` … `endsolid <name>` block, as lines. */
function asciiSolidBlock(tris: Triangle[], solidName: string): string[] {
  const lines = [`solid ${solidName}`];
  for (const [v0, v1, v2] of tris)
    lines.push(
      `  facet normal ${formatVec3(facetNormal(v0, v1, v2))}`,
      '    outer loop',
      `      vertex ${formatVec3(v0)}`,
      `      vertex ${formatVec3(v1)}`,
      `      vertex ${formatVec3(v2)}`,
      '    endloop',
      '  endfacet',
    );
  lines.push(`endsolid ${solidName}`);
  return lines;
}

/** ASCII STL with one named `solid` block per non-empty entity (name, else id). */
function buildPerEntityAsciiStl(parts: readonly ExportPart[]): string {
  const blocks = parts
    .filter((part) => part.tris.length > 0)
    .map((part) => asciiSolidBlock(part.tris, cleanSolidName(part.name ?? part.id)));
  return blocks.length > 0 ? blocks.flat().join('\n') : buildAsciiStl([], 'llull');
}

/** Single-line solid name: control characters and line breaks would corrupt the ASCII records. */
function cleanSolidName(name: string | undefined): string {
  return (name ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim() || 'llull';
}

/** Binary STL: 80-byte label header (never "solid ...", which trips ASCII sniffers), u32 count, 50 bytes per facet. */
function buildBinaryStl(tris: Triangle[], headerText: string): Uint8Array {
  const buf = new Uint8Array(84 + tris.length * 50);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < headerText.length && i < 80; i += 1) buf[i] = headerText.charCodeAt(i) & 0x7f;
  view.setUint32(80, tris.length, true);
  let offset = 84;
  for (const [v0, v1, v2] of tris) {
    for (const component of [...facetNormal(v0, v1, v2), ...v0, ...v1, ...v2]) {
      view.setFloat32(offset, component, true);
      offset += 4;
    }
    offset += 2; // attribute byte count, always 0
  }
  return buf;
}

export interface ExportStlData {
  /** Resolved format used ('ascii' | 'binary'). */
  format: 'ascii' | 'binary';
  /** Total number of triangles exported. */
  triangleCount: number;
  /** Present for format='ascii': the full ASCII STL text. */
  stl?: string;
  /** Present for format='binary': base64-encoded binary STL bytes. */
  stlBase64?: string;
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data.triangleCount >= 0; data.format matches the requested format;
 *            ASCII STL wraps content in 'solid <name>'…'endsolid <name>';
 *            binary STL is 84 + triangleCount*50 bytes, base64-encoded in stlBase64
 * @invariant kernel-optional: with an exact kernel honouring tessellation options, a body that keeps its exact recipe is re-tessellated at `chordTolerance` (default 0.1 document units, 0.5 rad), else its stored display mesh is exported (the display mesh scales its deflection with the size of the part, so it is not accuracy-bounded in absolute units); the summary says which path
 * @invariant instance arrays: every member of every array (or the arrays / `<arrayId>#<i>` members named in entityIds) is written as its own placed body; the summary counts them
 * @failure instance-array members over 2000000 triangles or 1000000 members -> EXPORT_ARRAY_BUDGET, nothing written
 * @failure 2D-only entities or unknown ids are silently skipped;
 *          empty selection or all-2D document → valid empty solid, triangleCount:0;
 *          never throws for user error
 */
export const exportStl = defineCommand({
  name: 'export_stl',
  annotations: { kernelOptional: true, readOnly: true },
  description:
    'Export the document (or a subset of entities) to STL format — the standard triangle-mesh ' +
    'interchange format accepted by slicers, mesh editors, and 3D printers. ' +
    'Produces a triangle tessellation in world space for every exportable 3D solid entity. ' +
    '2D shape entities (line, polyline, arc, circle, rectangle, text, dimension, etc.) are ' +
    'silently skipped — STL is a solid/mesh format. Returns the UNCHANGED document, affected:[], and a data object with: ' +
    '  format ("ascii"|"binary"), triangleCount (number of exported triangles),   stl (ASCII STL string — when format="ascii"), ' +
    '  stlBase64 (base64-encoded binary STL bytes — when format="binary"). ' +
    'Instance arrays (add_instance_array) are expanded: every member is written as a placed copy of its component, and entityIds may name an array id or a member reference "<arrayId>#<i>"; an expansion over 2000000 triangles or 1000000 members is refused (EXPORT_ARRAY_BUDGET). ' +
    'Supported entity kinds: box, cylinder, sphere, cone, torus, wedge, pyramid, extrusion, mesh. ' +
    'entityIds: omit to export all 3D entities; provide an array to export a subset. ' +
    'format: "ascii" (default, human-readable) or "binary" (more compact, required by some importers). ' +
    'name: optional solid name embedded in the STL header (default: the entity name when exactly one named ' +
    'entity is exported, else "llull"). perEntity: one named solid block per entity (ASCII). Does NOT modify the document.',
  params: z.object({
    confirmExportControlled,
    format: z
      .enum(['ascii', 'binary'])
      .optional()
      .describe(
        'STL output format. "ascii" (default): returns data.stl as a human-readable ASCII STL string. ' +
          '"binary": returns data.stlBase64 as a base64-encoded binary STL blob ' +
          '(84-byte header + 50 bytes per triangle). Most slicers accept both; binary is more compact for large meshes.',
      ),
    entityIds: z
      .array(z.string())
      .optional()
      .describe(
        'Array of entity ids to include in the export. Omit (or pass []) to export ALL ' +
          '3D solid entities in the document. 2D-only entities in the list are silently skipped. ' +
          'Unknown ids are also silently skipped with a note in summary.',
      ),
    perEntity: z
      .boolean()
      .optional()
      .describe(
        'ASCII only: write one "solid <entity name or id>" … "endsolid" block per entity (names from ' +
          'set_entity_name, else the entity id) instead of one merged solid; `name` is then ignored. ' +
          'Default false. Binary STL has no per-solid names.',
      ),
    useSelection: useSelectionField,
    chordTolerance: chordToleranceField,
    name: z
      .string()
      .optional()
      .describe(
        'Solid name to embed in the STL header (ASCII: "solid <name>"…"endsolid <name>"; ' +
          'binary: first bytes of the 80-byte header). Default: "llull". ' +
          'Use a meaningful name to help downstream tools identify the mesh.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_stl', 'stl', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const chosen = exportSelection(doc, 'export_stl', params.entityIds, params.useSelection, '3d', 'entityIds');
    if (selectionRefused(chosen)) return chosen;
    const fmt: 'ascii' | 'binary' = params.format === 'binary' ? 'binary' : 'ascii';
    const used = exportTessellation(ctx, params.chordTolerance);
    const { meshAssets } = ctx ?? currentContext();
    const expansion = expandInstanceArrays(doc, chosen.ids, 'export_stl', meshAssets);
    if (!isExpansion(expansion)) return expansion;
    const collected = collectExportParts(expansion.doc, expansion.entityIds, meshAssets, used);
    const overBudget = budgetRefusal(doc, 'export_stl', used.chordTolerance, collected.overBudget);
    if (overBudget !== null) return overBudget;
    const unreadable = exportAssetRefusal(doc, 'export_stl', collected.unreadable);
    if (unreadable !== null) return unreadable;
    const tris = collected.parts.flatMap((part) => part.tris);
    const triangleCount = tris.length;
    const nonEmpty = collected.parts.filter((part) => part.tris.length > 0);
    // A lone named entity names its solid; several entities need `name` or `perEntity`.
    const solidName = cleanSolidName(params.name ?? (nonEmpty.length === 1 ? nonEmpty[0]?.name : undefined));
    const summary =
      exportSummary('export_stl', fmt, { ...collected, tris, tessellation: tessellationReport(used, collected) }) +
      arrayExportNote(expansion);
    const data: ExportStlData =
      fmt === 'ascii'
        ? {
            format: 'ascii',
            triangleCount,
            stl: params.perEntity === true ? buildPerEntityAsciiStl(collected.parts) : buildAsciiStl(tris, solidName),
          }
        : {
            format: 'binary',
            triangleCount,
            stlBase64: uint8ArrayToBase64(buildBinaryStl(tris, /^solid/i.test(solidName) ? `llull ${solidName}` : solidName)),
          };
    return report(doc, summary, data);
  },
});
