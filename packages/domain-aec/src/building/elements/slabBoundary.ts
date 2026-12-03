/** add_slab_by_boundary: slabs whose boundary is defined by reference to grid lines and steel members, with offsets (S3P-STR-06). */

import type { SlabEdge, SlabElement } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, vec2, z } from '@core/commands/schema';
import { fromMm } from '@core/model/units';
import { noop } from '@core/commands/noop';
import { planAreaM2 } from '../../shared/planArea';
import { duplicateSummary, findTwin, sameRing } from '../../shared/duplicates';
import { getBuilding, nextElementId, nextMark, resolveLevel, withElement } from '../model';
import { commitBuilding } from '../evaluate/evaluateElements';
import { levelIdParam } from '../levelParams';
import { layeredFields, layersText, parseSlabLayers, slabLayersSchema, SLAB_TYPE_MAX_LENGTH } from './slabLayers';
import { SLAB_EDGES_MAX, SLAB_EDGES_MIN, SLAB_EDGE_OFFSET_MAX, lineOf, resolveEdges } from './slabBoundaryDerive';

const OFFSET_TEXT =
  'Offset of the edge from its line in document units: 0 (default) = on the line, negative = inside the slab, positive = outside.';

const edgeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('grid').describe('Edge on the plan line of a grid axis.'),
    gridId: z.string().describe('Grid axis element id (add_grid_system / add_grid_axis); its plan line is the edge.'),
    offset: z.number().optional().describe(OFFSET_TEXT),
  }),
  z.object({
    kind: z.literal('member').describe('Edge on the plan line of a steel member.'),
    memberId: z
      .string()
      .describe('Steel member id (add_steel_member); the plan line through its start and end is the edge (not a vertical member).'),
    offset: z.number().optional().describe(OFFSET_TEXT),
  }),
  z.object({
    kind: z.literal('line').describe('Edge on a fixed plan line.'),
    start: vec2('Line start [x, y].'),
    end: vec2('Line end [x, y].'),
    offset: z.number().optional().describe(OFFSET_TEXT),
  }),
]);

/**
 * @affects creates 1 slab whose outline follows the grid axes / steel members it references (re-derived when they move)
 * @invariant outline vertices = meetings of consecutive edge lines, after each edge's offset (0 on the line, negative inside, positive outside); a deleted reference freezes its edge in place
 * @failure fewer than 3 edges, unknown grid / member, vertical member, parallel consecutive edges, degenerate loop, unknown level, bad layers / thickness -> no-op
 */
export const addSlabByBoundary = defineCommand({
  name: 'add_slab_by_boundary',
  description:
    'Add a slab whose boundary is defined by reference (Smart 3D "Place Slab" by boundaries): an ordered closed loop of edges around the slab, each the plan line of a grid axis (kind "grid"), of a steel member ' +
    '(kind "member", through its start and end) or a fixed line (kind "line"), with an offset (0 = on the line, negative = inside, positive = outside; document units). Consecutive edges must not be parallel; vertices are the meetings of consecutive lines. ' +
    'The stored boundary is re-derived whenever the building changes: move or edit a grid axis or member and the slab follows (a deleted reference freezes its edge where it was; move_building_element of the slab alone detaches it from its references). ' +
    'Top at level elevation + offset like add_slab; optional slabType and layers (see set_slab_layers) give a composition. Refused if a slab with the same outline, offset and role is already on the level.',
  params: z.object({
    edges: z.array(edgeSchema).describe(`3-64 edges in order around the perimeter (clockwise or counter-clockwise).`),
    levelId: levelIdParam,
    thickness: z
      .number()
      .optional()
      .describe('Slab thickness (> 0), document units. Default 200 mm; ignored when layers are given (the sum).'),
    offset: z.number().optional().describe('Top-of-slab offset from the level elevation. Default 0.'),
    role: z.enum(['floor', 'roof', 'foundation']).optional().describe('Slab role. Default floor.'),
    material: z.string().optional().describe('Material. Default concrete; the structure layer when layers are given.'),
    slabType: z.string().max(SLAB_TYPE_MAX_LENGTH).optional().describe('Type label, e.g. "slab on grade".'),
    layers: slabLayersSchema.optional().describe('Composition from the top face down (see set_slab_layers).'),
  }),
  run: (doc, { edges, levelId, thickness, offset = 0, role = 'floor', material, slabType, layers }): CommandResult => {
    if (edges.length < SLAB_EDGES_MIN || edges.length > SLAB_EDGES_MAX)
      return noop(doc, `add_slab_by_boundary failed: give ${SLAB_EDGES_MIN}-${SLAB_EDGES_MAX} edges.`);
    const building = getBuilding(doc);
    const stored = edges.map((edge): SlabEdge => ({ ...edge, offset: edge.offset ?? 0 }) as SlabEdge);
    const missing = stored.flatMap((edge) =>
      edge.kind !== 'line' && lineOf(building, edge) === null ? [edge.kind === 'grid' ? edge.gridId : edge.memberId] : [],
    );
    if (missing.length > 0)
      return noop(
        doc,
        `add_slab_by_boundary failed: no grid axis / steel member (non-vertical) with id ${[...new Set(missing)].join(', ')}.`,
      );
    if (stored.some((edge) => !Number.isFinite(edge.offset) || Math.abs(edge.offset) > SLAB_EDGE_OFFSET_MAX))
      return noop(doc, 'add_slab_by_boundary failed: offsets must be finite.');
    const outline = resolveEdges(building, stored);
    if (outline === null)
      return noop(
        doc,
        'add_slab_by_boundary failed: the edges do not form a closed loop (consecutive edges parallel, or the loop collapses with these offsets).',
      );
    const parsed = layers === undefined ? undefined : parseSlabLayers(layers);
    if (typeof parsed === 'string') return noop(doc, `add_slab_by_boundary failed: ${parsed}.`);
    const resolvedThickness = parsed === undefined ? (thickness ?? fromMm(doc, 200)) : layeredFields(parsed).thickness;
    if (!(resolvedThickness > 0)) return noop(doc, 'add_slab_by_boundary failed: thickness must be > 0.');
    const memberLevel = stored.flatMap((edge) => {
      const element = edge.kind === 'member' ? building.elements[edge.memberId] : undefined;
      return element?.category === 'member' ? [element.levelId] : [];
    })[0];
    const resolution = resolveLevel(doc, building, levelId ?? memberLevel);
    if (!resolution.ok) return noop(doc, `add_slab_by_boundary failed: ${resolution.reason}.`);
    const twin = findTwin(
      resolution.building,
      'slab',
      resolution.level.id,
      (element) => element.offset === offset && element.role === role && sameRing(element.boundary, outline),
    );
    if (twin) return noop(doc, duplicateSummary('add_slab_by_boundary', twin, 'a slab with this outline'));
    const slab: SlabElement = {
      id: nextElementId(resolution.building, 'slab'),
      category: 'slab',
      mark: nextMark(resolution.building, 'slab'),
      entityIds: [],
      levelId: resolution.level.id,
      boundary: outline,
      thickness: resolvedThickness,
      offset,
      role,
      material: material?.trim() || 'concrete',
      ...(parsed === undefined ? {} : layeredFields(parsed)),
      ...(slabType === undefined || slabType.trim() === '' ? {} : { slabType: slabType.trim() }),
      edges: stored,
    };
    return commitBuilding(
      doc,
      withElement(resolution.building, slab),
      [slab.id],
      `Added ${role} slab ${slab.mark} (${slab.id}) on ${resolution.level.name} from ${stored.length} referenced edge(s) (${stored.map((edge) => (edge.kind === 'line' ? 'line' : edge.kind === 'grid' ? edge.gridId : edge.memberId)).join(', ')}): area ${planAreaM2(doc, outline).toFixed(2)} m², thickness ${resolvedThickness} ${doc.units}${parsed === undefined ? '' : ` (${layersText(parsed)})`}.`,
      { elementId: slab.id, boundary: outline },
    );
  },
});
