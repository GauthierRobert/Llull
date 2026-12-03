import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { fileSlug } from '../../../building/model';
import { unknownLevelFailure } from '../../../building/levelLookup';
import { buildAnalysisModel, writeAnalysisModel } from './analysisModel';

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant the text is a pure function of the steel members: byte-identical for the same document; ids are llull ids (member = element id, node = `N<x>_<y>_<z>` of its coordinates), stable across exports and across every edit that does not move or remove the member / point; nodes = distinct member end points, members = every steel member of the scope
 * @invariant export gate: a document using ITAR / EAR marked material refuses (MAT_EXPORT_CONTROLLED / MAT_HUMAN_GATE) and returns no data
 * @failure unknown levelId -> no-op naming the levels; a document without steel members -> an empty model (counts 0), not a refusal
 */
export const exportAnalysisModel = defineCommand({
  name: 'export_analysis_model',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export the steel members (add_steel_member, pipe racks, platforms) as a structural analysis model in the llull-sam-1 text format, for an external analysis program (a translator to STAAD / SAP2000 is outside llull). ' +
    'Line oriented, # starts a comment: UNITS mm N; NODE <id> <x> <y> <z> (mm, world, one per distinct member end point); MEMBER <id> <node1> <node2> <section> <material> <releases> (releases = two letters for the start and end, F moment-continuous, ' +
    'P released about both bending axes: columns FF, beam ends P unless declared rigid, braces PP); SUPPORT <node> <dofs> (the base of each column that no other column stands on: UX,UY,UZ for a pinned base, all six when its fixity is fixed); ' +
    'LOADCASE G (self-weight) and LOAD G member <id> UDL GZ <N/mm, negative = downward> (catalogue mass per metre, fireproofing mass included, x g). Ids are llull ids and stable across exports: a member keeps its element id, a node is "N<x>_<y>_<z>" (its coordinates in mm), so deleting another member never renames it. ' +
    'Members are never split: a member end that lies on another member between its nodes (a beam framing into a column) is listed in data.unconnected and as a # UNCONNECTED comment, for the program to connect. ' +
    'Floor, equipment, pipe and wind loads are NOT exported (check_steel_members derives them; they are not stored). Returns data = { format, filename, text, sha256, counts { nodes, members, supports, loadCases, loads, unconnected }, nodes, members, supports, unconnected, warnings }. Does not modify the document.',
  params: z.object({
    confirmExportControlled,
    format: z.literal('llull-sam-1').optional().describe('The only format: "llull-sam-1" (default).'),
    levelId: z.string().optional().describe('Only the members of this level (add_level id). Default: every steel member.'),
    includeLoads: z.boolean().optional().describe('Write the self-weight load case (default true); false writes none.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_analysis_model', 'data', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const failure = unknownLevelFailure(doc, 'export_analysis_model', params.levelId);
    if (failure !== undefined) return failure;
    const model = buildAnalysisModel(doc, { levelId: params.levelId, includeLoads: params.includeLoads !== false });
    const text = writeAnalysisModel(model);
    const warnings = [
      ...model.members
        .filter((member) => !member.sectionKnown)
        .map((member) => `${member.id}: section "${member.section}" is not in the steel catalogue; its self-weight is not written`),
      ...(model.unconnected.length === 0
        ? []
        : [`${model.unconnected.length} member end(s) lie on another member between its nodes: connect them in the analysis program`]),
    ];
    const counts = {
      nodes: model.nodes.length,
      members: model.members.length,
      supports: model.supports.length,
      loadCases: model.loadCases.length,
      loads: model.loads.length,
      unconnected: model.unconnected.length,
    };
    return report(
      doc,
      `export_analysis_model: llull-sam-1 with ${counts.nodes} node(s), ${counts.members} member(s), ${counts.supports} support(s), ${counts.loads} load(s)${counts.unconnected === 0 ? '' : `, ${counts.unconnected} unconnected end(s)`}.`,
      {
        format: 'llull-sam-1',
        filename: `${fileSlug(doc.building?.project.name ?? '', 'llull')}.sam`,
        text,
        sha256: sha256Hex(text),
        counts,
        nodes: model.nodes.map((node) => ({ id: node.id, point: node.point })),
        members: model.members,
        supports: model.supports,
        unconnected: model.unconnected,
        warnings,
      },
    );
  },
});
