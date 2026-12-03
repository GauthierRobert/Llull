/** `create_drawings_by_query` (FR-S3P-36): one drawing per object returned by a query, e.g. one per pump. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { borderSchema, paperSchema, reportsSchema, scalarSchema, viewInputSchema } from '../schemas';
import { buildCatalog } from '../read';
import { createDrawings, type NewDrawing } from './create';
import { normaliseViews, unitsRefusal } from './shared';
import { MAX_VIEWS } from '../limits';

const DEFAULT_MARGIN_MM = 1000;

/**
 * @affects systems.drawings.drawings[new ids] (`drawing-<step>.<k>`)
 * @invariant the query matches objects by kind and equal properties; the window of each drawing is the object extent grown by margin on every side (default 1000 mm); objects the style draws inside it are drawn; the object is the source of the drawing: moving it moves the window and makes the drawing out of date; all or none
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; nothing matches -> DRW_QUERY_EMPTY; unknown style -> DRW_STYLE_UNKNOWN; bad view -> DRW_VIEW_INVALID; same name twice -> DRW_DRAWING_EXISTS
 */
export const createDrawingsByQuery = defineCommand({
  name: 'create_drawings_by_query',
  description:
    'Create one drawing per object returned by a query: query { kind (pipe_run, duct_run, tray_run, support, equipment, member, column ...), properties? (equal values of the label fields, e.g. { "tag": "P-101" } or { "lineNumber": "100-P-1001-CS150" }) }. ' +
    'Each drawing shows the object and its surroundings (the object extent grown by margin mm, default 1000) in the views of the view style (default plan), named "<tag> <views>". Same views / paper / reports / border options as create_volume_drawings. ' +
    'Returns data.drawings = [{ id, name, source, views, scale, revision, contentHash, svgSha256, objects, labels, fits }].',
  params: z.object({
    query: z
      .object({
        kind: z.string().min(1).describe('Object kind: pipe_run, equipment, support, member ...'),
        properties: z
          .record(z.string(), scalarSchema)
          .describe('Keep only objects whose property equals the value (tag, lineNumber, dn, name ...).')
          .optional(),
      })
      .describe('Which objects get a drawing.'),
    viewStyle: z.string().min(1).describe('View style id (defined or delivered).'),
    views: z.array(viewInputSchema).min(1).max(MAX_VIEWS).describe('Views of the sheet (default: the style default views).').optional(),
    margin: z.number().finite().min(0).max(1e6).describe('Margin around the object, mm (default 1000).').optional(),
    paper: paperSchema.describe('Paper size (default A3).').optional(),
    scale: z.number().finite().min(1).max(1e6).describe('Scale denominator (default: the smallest standard scale that fits).').optional(),
    border: borderSchema.describe('frame (default) or none.').optional(),
    reports: reportsSchema
      .describe('Embedded tables: bom, nozzle_schedule, line_list, equipment_list, support_bom, cable_schedule.')
      .optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = unitsRefusal(doc, 'create_drawings_by_query');
    if (refused !== null) return refused;
    const views = params.views === undefined ? undefined : normaliseViews(params.views);
    if (typeof views === 'string') return refuseDrawings(doc, 'create_drawings_by_query', 'DRW_VIEW_INVALID', views, [], ['views']);
    const catalog = buildCatalog(doc);
    const wanted = Object.entries(params.query.properties ?? {});
    const matches = catalog.objects.filter(
      (object) =>
        object.kind === params.query.kind &&
        wanted.every(([key, value]) => Object.hasOwn(object.properties, key) && object.properties[key] === value),
    );
    if (matches.length === 0)
      return refuseDrawings(
        doc,
        'create_drawings_by_query',
        'DRW_QUERY_EMPTY',
        `no ${params.query.kind} object matches the query`,
        [],
        ['query'],
      );
    const items: NewDrawing[] = matches.map((object) => ({
      base: object.tag,
      source: {
        kind: 'query',
        objectKind: object.kind,
        ...(params.query.properties === undefined ? {} : { properties: params.query.properties }),
        objectId: object.id,
        objectTag: object.tag,
      },
    }));
    return createDrawings(
      doc,
      'create_drawings_by_query',
      items,
      {
        viewStyle: params.viewStyle,
        views,
        paper: params.paper ?? 'A3',
        scale: params.scale,
        border: params.border ?? 'frame',
        reports: params.reports ?? [],
        margin: params.margin ?? DEFAULT_MARGIN_MM,
      },
      catalog,
      ctx?.hiddenLines,
    );
  },
});
