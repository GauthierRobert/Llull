import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { fileSlug } from '../../../building/model';
import { unknownLevelFailure } from '../../../building/levelLookup';
import { buildAnalysisModel, writeAnalysisModel } from './analysisModel';

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant the text is a pure function of the steel members: byte-identical for the same document; ids are llull ids (member = element id, node = `N<x>_<y>_<z>` of its coordinates), stable across exports and across every edit that does not move or remove the member / point; nodes = distinct member end points, members = every steel member of the scope, split where another member ends on it
 * @invariant export gate: a document using ITAR / EAR marked material refuses (MAT_EXPORT_CONTROLLED / MAT_HUMAN_GATE) and returns no data
 * @invariant a member with a cardinal point other than 5 keeps its nodes on the axis; the OFFSET record is the stated rigid link (mm, global axes) to the section centroid line
 * @failure unknown levelId -> no-op naming the levels; a document without steel members -> an empty model (counts 0), not a refusal
 */
export const exportAnalysisModel = defineCommand({
  name: 'export_analysis_model',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export the steel members (add_steel_member, pipe racks, platforms) as a structural analysis model in the llull-sam-1 text format, for an external analysis program (a translator to STAAD / SAP2000 is outside llull). ' +
    'Line oriented, # starts a comment: UNITS mm N; NODE <id> <x> <y> <z> (mm, world, one per distinct member end point); MEMBER <id> <node1> <node2> <section> <material> <releases> (releases = two letters for the start and end, F moment-continuous, ' +
    'P released about both bending axes: columns FF, beam ends P unless declared rigid, braces PP); OFFSET <member> <dx1> <dy1> <dz1> <dx2> <dy2> <dz2> (only for a member with a cardinal point other than 5: the rigid link, mm in global axes, from each node, which sits on the member axis through its cardinal point, to the section centroid line the analysis member runs along; the pieces of a split member get the interpolated link); SUPPORT <node> <dofs> (the base of each column that no other column stands on: UX,UY,UZ for a pinned base, all six when its fixity is fixed); ' +
    'LOADCASE G permanent / Q imposed / W wind and LOAD <case> member <id> UDL <GX|GY|GZ> <N/mm> [<from> <to> mm from the first node] or LOAD <case> member <id> POINT GZ <N> <at mm> (negative GZ = downward): the loads check_steel_members derives for every floor beam (its self weight with the fireproofing mass, floor slabs, equipment, pipes, cable trays, steel-stair landings), the self weight of every other member, and a wind load only when `wind` is given (project input: pressure x width on every column); ' +
    'COMBINATION <id> <factor> <case> ...: EN 1990 ULS1 1.35 G + 1.5 Q, SLS1 G + Q; with wind also ULS2 1.35 G + 1.5 W + 1.5 psi0 Q (wind leading), ULS3 1.35 G + 1.5 Q + 0.9 W (psi0,w = 0.6), ULS4 1.0 G + 1.5 W (uplift / overturning; written as 1.0 E when equipment or pipes stand on the steel: LOADCASE E is G with every equipment at its empty weight, 0 and a warning when none is known, and the pipes empty), SLS2 G + W + psi0 Q, SLS3 G + Q + 0.6 W; psi0 of Q is imposedPsi0 (default 0.7). Ids are llull ids and stable across exports: a member keeps its element id, a node is "N<x>_<y>_<z>" (its coordinates in mm), so deleting another member never renames it. ' +
    'A member is split where another member ends on it (a beam framing into a column): the pieces are "<id>/1", "<id>/2" ... along the axis, joined by F-continuous cuts (splitAtJoints false keeps members whole and lists the ends in data.unconnected and as # UNCONNECTED comments). CIS/2 analytical belongs to the Smart 3D interop pack (export_cis2) and is not written here. ' +
    'Returns data = { format, filename, text, sha256, counts { nodes, members (pieces), elements (steel members), supports, loadCases, loads, combinations, unconnected }, nodes, members, supports, combinations, unconnected, warnings }. Does not modify the document.',
  params: z.object({
    confirmExportControlled,
    format: z.literal('llull-sam-1').optional().describe('The only format: "llull-sam-1" (default).'),
    levelId: z.string().optional().describe('Only the members of this level (add_level id). Default: every steel member.'),
    includeLoads: z.boolean().optional().describe('Write the load cases, loads and combinations (default true); false writes none.'),
    splitAtJoints: z.boolean().optional().describe('Split a member where another member ends on it (default true).'),
    floorDeadLoad: z
      .number()
      .min(0)
      .max(1e4)
      .optional()
      .describe('Permanent load of floor gratings / finishes, kN/m2, on top of the slab own weight (as check_steel_members). Default 0.5.'),
    slabSelfWeight: z
      .boolean()
      .optional()
      .describe(
        'Add the own weight of the floor slabs (as check_steel_members): thickness x unit weight, concrete 25 kN/m3. Default true; false when floorDeadLoad already contains it.',
      ),
    imposedLoad: z.number().min(0).max(1e4).optional().describe('Imposed load on floors, kN/m2 (as check_steel_members). Default 5.'),
    pipeContentDensity: z
      .number()
      .min(0)
      .max(1e5)
      .optional()
      .describe('Density of pipe contents, kg/m3 (as check_steel_members). Default 1000.'),
    cableTrayWeight: z
      .number()
      .min(0)
      .max(1e5)
      .optional()
      .describe('Weight of a cable tray with cables, kg/m (as check_steel_members). Default 75.'),
    imposedPsi0: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe(
        'psi0 of the imposed load Q in the wind combinations (EN 1990 table A1.1: 0.7 for categories A to D, 1.0 for storage, category E). Default 0.7 (assumed: set it for a storage floor).',
      ),
    wind: z
      .object({
        pressureKPa: z
          .number()
          .positive()
          .max(1e3)
          .describe('Design wind pressure incl. the shape factor, kPa (a project input: nothing is derived from a code).'),
        widthMm: z.number().positive().max(1e6).describe('Tributary width of every column, mm.'),
        direction: z.enum(['+X', '-X', '+Y', '-Y']).describe('Global direction the wind acts in.'),
      })
      .optional()
      .describe('A wind case W: pressure x width as a uniform load on every column along its length. Omit for no wind.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_analysis_model', 'data', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const failure = unknownLevelFailure(doc, 'export_analysis_model', params.levelId);
    if (failure !== undefined) return failure;
    const model = buildAnalysisModel(doc, {
      levelId: params.levelId,
      includeLoads: params.includeLoads !== false,
      splitAtJoints: params.splitAtJoints !== false,
      loads: {
        floorDeadLoad: params.floorDeadLoad ?? 0.5,
        slabSelfWeight: params.slabSelfWeight ?? true,
        imposedLoad: params.imposedLoad ?? 5,
        pipeContentDensity: params.pipeContentDensity ?? 1000,
        cableTrayWeight: params.cableTrayWeight ?? 75,
        wind: params.wind,
        imposedPsi0: params.imposedPsi0,
      },
    });
    const text = writeAnalysisModel(model);
    const warnings = [
      ...model.loadWarnings,
      ...model.members
        .filter((member) => !member.sectionKnown)
        .map((member) => `${member.id}: section "${member.section}" is not in the steel catalogue; its self-weight is not written`),
      ...[...new Set(model.members.filter((member) => member.link !== undefined).map((member) => member.parent))].map(
        (parent) =>
          `${parent}: cardinal point other than 5, the nodes are on the member axis and the OFFSET record is the rigid link to the centroid line`,
      ),
      ...(model.unconnected.length === 0
        ? []
        : [`${model.unconnected.length} member end(s) lie on another member between its nodes: connect them in the analysis program`]),
    ];
    const counts = {
      nodes: model.nodes.length,
      members: model.members.length,
      elements: model.elements,
      supports: model.supports.length,
      loadCases: model.loadCases.length,
      loads: model.loads.length,
      combinations: model.combinations.length,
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
        combinations: model.combinations,
        unconnected: model.unconnected,
        warnings,
      },
    );
  },
});
