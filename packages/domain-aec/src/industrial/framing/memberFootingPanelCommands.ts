import type { Vec3 } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, vec2, z } from '@core/commands/schema';
import { getBuilding, resolveLevel } from '../../building/model';
import { noop } from '@core/commands/noop';
import { commitBuilding } from '../../building/evaluate/evaluateElements';
import { appendPanel } from '../foundations/footingPanelSupport';
import { FOOTING_COLUMNS_MAX } from '../foundations/footingGroup';
import { buildFootings, footingNote, withBasePlates } from '../foundations/footingAdd';
import { toVec3 } from '../common/memberSupport';
import { levelIdParam } from '../../building/levelParams';

/**
 * @affects creates 1 pad footing, or one under every column foot of the level, or one combined pad under a column group (+ base plates under its steel columns with basePlate)
 * @invariant a combined pad is sized to the bounding box of its column footprints + edge and re-derived when a column moves (a column that is gone leaves the group); plinth = concrete block under each column foot on the pad, grout = bed on its top (plan size of the plinth), both repeated per carried column
 * @failure no location / location already has a footing / no columns / a column of columnIds already on a footing / not a column / columns on different levels / sizes <= 0 -> no-op
 */
export const addFooting = defineCommand({
  name: 'add_footing',
  description:
    'Add concrete pad footings with default sizes (to size and reinforce them from the loads, run design_footings afterwards; to verify them, check_foundations): one at a plan location, or (underColumns: true) one under every steel and concrete column foot of the ' +
    'level (underColumns wins over location), or ONE COMBINED footing under several columns (columnIds: steel column members or concrete columns of one level; the pad is sized to the bounding box of their footprints + edge on every side and follows them when they move; location, underColumns, width and length are then ignored). With underColumns, feet that already carry a footing on the level (within 10 mm) are ' +
    'skipped and the command is refused when none is left; an explicit location that already carries a footing on the level (within 10 ' +
    'mm) is refused, and so is a combined footing over a column that already stands on one. Top of footing at level + topOffset (default −300 mm); default 1500 × 1500 × 600 mm. ' +
    'Plinth and grout (the equipment-foundation concrete-top / grout idea): plinthHeight > 0 adds a concrete plinth on the pad under every carried column foot (plan plinthWidth × plinthLength, default the column footprint + 2 × 100 mm), grout > 0 a grout bed of that thickness on the plinth (or the pad) under the base plate; both are drawn, exported with the IFC footing and reported by quantity_takeoff (footing.plinth / footing.grout). ' +
    'basePlate: true also adds base plates with anchor bolts under the steel columns the footing carries (add_base_plates defaults; columns that already have one are skipped). design_group_footings designs single and combined pads under non-portal steel columns (load take-down from the member analysis); design_footings (portal frames) resizing a combined pad under its single portal column grows the pad edge (the larger growth on both axes), so the pad stays derivable from its columns.',
  params: z.object({
    location: vec2('Footing centre [x, y].').optional(),
    underColumns: z.boolean().optional().describe('Place one under each steel or concrete column foot of the level (ignores location).'),
    columnIds: z
      .array(z.string())
      .min(1)
      .max(FOOTING_COLUMNS_MAX)
      .optional()
      .describe(
        'Combined footing: ids of the steel column members (add_steel_member role column) or concrete columns (add_column) one pad carries, all on one level.',
      ),
    edge: z
      .number()
      .min(0)
      .optional()
      .describe('Combined footing: margin from the outer column footprints to the pad edge, in document units. Default 300 mm.'),
    width: z.number().optional().describe('Size along X, in document units. Default 1500 mm.'),
    length: z.number().optional().describe('Size along Y, in document units. Default = width.'),
    thickness: z.number().optional().describe('Depth of the pad, in document units. Default 600 mm.'),
    topOffset: z.number().optional().describe('Top of footing relative to the level, in document units. Default −300 mm.'),
    levelId: levelIdParam,
    material: z.string().optional().describe('Default concrete.'),
    grout: z
      .number()
      .min(0)
      .optional()
      .describe('Grout bed thickness on the plinth (or the pad) under the base plate, in document units. Default 0 (none).'),
    plinthHeight: z
      .number()
      .min(0)
      .optional()
      .describe('Concrete plinth height above the pad top under every carried column foot, in document units. Default 0 (none).'),
    plinthWidth: z
      .number()
      .positive()
      .optional()
      .describe('Plinth / grout size along X, in document units. Default the column footprint + 2 × 100 mm (500 mm without a column).'),
    plinthLength: z.number().positive().optional().describe('Plinth / grout size along Y, in document units. Default as plinthWidth.'),
    basePlate: z
      .boolean()
      .optional()
      .describe('Also add base plates with anchor bolts under the steel columns the footing carries. Default false.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { width, length, thickness, plinthWidth, plinthLength } = params;
    const positive = (value: number | undefined): boolean => value === undefined || value > 0;
    if (![width, length, thickness, plinthWidth, plinthLength].every(positive))
      return noop(doc, 'add_footing failed: width, length, thickness and the plinth sizes must be > 0.');
    const building = getBuilding(doc);
    const firstColumn = params.columnIds
      ?.map((id) => building.elements[id])
      .find((element) => element !== undefined && 'levelId' in element);
    const resolution = resolveLevel(
      doc,
      building,
      params.levelId ?? (firstColumn !== undefined && 'levelId' in firstColumn ? firstColumn.levelId : undefined),
    );
    if (!resolution.ok) return noop(doc, `add_footing failed: ${resolution.reason}.`);
    const built = buildFootings(doc, resolution.building, resolution.level.id, params);
    if (!built.ok) return noop(doc, `add_footing failed: ${built.reason}.`);
    const committed = commitBuilding(
      doc,
      built.building,
      built.ids,
      `Added ${built.ids.length} pad footing(s) ${built.ids.join(', ')}${footingNote(params, built.columnIds)}.`,
      { elementIds: built.ids },
    );
    if (params.basePlate !== true) return committed;
    return withBasePlates(committed, built, ctx);
  },
});

const MAX_PANEL_CORNERS = 500;

/**
 * @affects creates 1 cladding panel (mesh on layer A-CLAD)
 * @failure < 3 corners / degenerate plane / thickness <= 0 -> no-op
 */
export const addPanel = defineCommand({
  name: 'add_panel',
  description:
    'Add a planar cladding, roofing or sandwich panel through 3D corners [[x, y, z], …] (z above the level). The panel thickness grows ' +
    'along the plane normal (right-hand rule on the corner order). Use for pitched roofs, façades and gables.',
  params: z.object({
    corners: z.array(z.array(z.number())).describe('Coplanar corners [[x, y, z], …], 3 to 500.'),
    role: z.enum(['roof', 'wall']).optional().describe('Roofing or wall cladding. Default wall.'),
    thickness: z.number().optional().describe('Panel thickness, in document units. Default 80 mm.'),
    levelId: levelIdParam,
    material: z.string().optional().describe('Default sandwich-panel (or steel-sheet, …).'),
  }),
  run: (doc, { corners, role = 'wall', thickness, levelId, material }): CommandResult => {
    if (corners.length > MAX_PANEL_CORNERS) {
      return noop(
        doc,
        `add_panel failed: at most ${MAX_PANEL_CORNERS} corners (got ${corners.length}); a panel is a planar polygon, split a complex outline.`,
      );
    }
    const points = corners.map(toVec3);
    if (points.length < 3 || points.some((point) => point === null))
      return noop(doc, 'add_panel failed: corners must be ≥ 3 [x, y, z] points.');
    if (thickness !== undefined && !(thickness > 0)) return noop(doc, 'add_panel failed: thickness must be > 0.');
    const resolution = resolveLevel(doc, getBuilding(doc), levelId);
    if (!resolution.ok) return noop(doc, `add_panel failed: ${resolution.reason}.`);
    const added = appendPanel(doc, resolution.building, resolution.level.id, { corners: points as Vec3[], role, thickness, material });
    if (!added) return noop(doc, 'add_panel failed: the corners do not span a plane.');
    return commitBuilding(
      doc,
      added.building,
      [added.id],
      (document) => `Added ${role} panel ${document.building?.elements[added.id]?.mark ?? ''} (${added.id}).`,
      { elementId: added.id },
    );
  },
});
