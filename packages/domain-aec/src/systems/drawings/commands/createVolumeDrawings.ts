/** `create_volume_drawings` (FR-S3P-36): one drawing per drawing volume with the views of every discipline inside, labels and dimensions from the view style. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { borderSchema, paperSchema, reportsSchema, viewInputSchema } from '../schemas';
import { findSpace, getSpaces } from '../../spaces/model';
import { volumeOf } from '../../spaces/volume';
import { createDrawings, type NewDrawing } from './create';
import { normaliseViews, unitsRefusal } from './shared';
import { MAX_KEY_PLAN, MAX_VIEWS } from '../limits';

/**
 * @affects systems.drawings.drawings[new ids] (`drawing-<step>.<k>`)
 * @invariant one drawing per volume, all views on one sheet at one standard scale; the record keeps the content hash (sha256 of the canonical JSON of the objects of the volume as the style reads them), the svg hash and revision 0; generation is a pure function of the document (byte-identical svg); all or none
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; volume not a drawing_volume space -> DRW_VOLUME_UNKNOWN; attached volume whose host is gone -> DRW_VOLUME_HOST_MISSING; unknown style -> DRW_STYLE_UNKNOWN; bad view -> DRW_VIEW_INVALID; same name twice -> DRW_DRAWING_EXISTS
 */
export const createVolumeDrawings = defineCommand({
  name: 'create_volume_drawings',
  description:
    'Create one drawing per drawing volume (a space of kind drawing_volume, id or name; one or several): plan / section / elevation / detail views of EVERY discipline inside the volume (piping, equipment, steel and building, HVAC, cable trays, supports; objects overlapping the volume, drawn clipped to it) ' +
    'with the labels, elevations and dimensions of the view style (define_view_style, or a delivered style such as piping_plan; list_view_styles), a border and title block. ' +
    'Views default to the style defaultViews (plan); a view is "plan" | "section" | "elevation" | "detail" or { view, direction north|south|east|west, cutAt, window }; a section removes the model nearer than cutAt (default the middle of the volume); a detail enlarges a plan window. ' +
    'reports adds embedded tables: bom, nozzle_schedule, line_list, equipment_list, support_bom, cable_schedule. The drawing is named "<volume> <views>" (e.g. "AREA-A plan"), stores its content hash, svg hash and revision, and goes out of date when the model inside changes (refresh_drawings, update_drawings). ' +
    'Export it with export_volume_drawing. Returns data.drawings = [{ id, name, source, views, scale, revision, contentHash, svgSha256, objects, labels, keyPlanVolumes, fits }].',
  params: z.object({
    volume: z
      .union([z.string().min(1), z.array(z.string().min(1)).min(1).max(MAX_KEY_PLAN)])
      .describe('Id or name of a drawing_volume space, or a list of them: one drawing each.'),
    viewStyle: z.string().min(1).describe('View style id: one made by define_view_style or a delivered one.'),
    views: z
      .array(viewInputSchema)
      .min(1)
      .max(MAX_VIEWS)
      .describe('Views of the sheet (default: the style default views, plan).')
      .optional(),
    paper: paperSchema.describe('Paper size, landscape ISO A0..A4 (default A1).').optional(),
    scale: z
      .number()
      .finite()
      .min(1)
      .max(1e6)
      .describe('Scale denominator, 50 = 1:50 (default: the smallest standard scale that fits).')
      .optional(),
    border: borderSchema.describe('frame = border and title block (default), none = views only.').optional(),
    reports: reportsSchema
      .describe('Embedded tables: bom, nozzle_schedule, line_list, equipment_list, support_bom, cable_schedule.')
      .optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = unitsRefusal(doc, 'create_volume_drawings');
    if (refused !== null) return refused;
    const views = params.views === undefined ? undefined : normaliseViews(params.views);
    if (typeof views === 'string') return refuseDrawings(doc, 'create_volume_drawings', 'DRW_VIEW_INVALID', views, [], ['views']);
    const spaces = getSpaces(doc);
    const items: NewDrawing[] = [];
    const seen = new Set<string>();
    for (const reference of typeof params.volume === 'string' ? [params.volume] : params.volume) {
      const space = findSpace(spaces, reference);
      if (space?.kind !== 'drawing_volume')
        return refuseDrawings(
          doc,
          'create_volume_drawings',
          'DRW_VOLUME_UNKNOWN',
          `no drawing_volume space "${reference}"`,
          [reference],
          ['volume'],
        );
      if (volumeOf(doc, space) === null)
        return refuseDrawings(
          doc,
          'create_volume_drawings',
          'DRW_VOLUME_HOST_MISSING',
          `${space.name} is attached to an object that no longer exists`,
          [space.id],
        );
      if (seen.has(space.id)) continue;
      seen.add(space.id);
      items.push({ source: { kind: 'volume', spaceId: space.id }, base: space.name });
    }
    return createDrawings(
      doc,
      'create_volume_drawings',
      items,
      {
        viewStyle: params.viewStyle,
        views,
        paper: params.paper ?? 'A1',
        scale: params.scale,
        border: params.border ?? 'frame',
        reports: params.reports ?? [],
        margin: 0,
      },
      undefined,
      ctx?.hiddenLines,
    );
  },
});
