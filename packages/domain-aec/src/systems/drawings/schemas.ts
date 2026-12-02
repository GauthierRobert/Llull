/** Zod shapes shared by the drawing commands and the slice validator. */

import { vec2, z } from '@core/commands/schema';
import { PAPER_SIZES } from '@core/model/sheet';
import { BORDERS, COLOURS, DIMENSION_TARGETS, DIRECTIONS, REPORTS, VIEW_KINDS } from './model';
import { MAX_KIND_LENGTH, MAX_KINDS, MAX_LABELS, MAX_TEMPLATE_LENGTH } from './limits';

export const scalarSchema = z.union([z.string(), z.number().finite(), z.boolean()]);

export const viewSchema = z
  .object({
    view: z
      .enum(VIEW_KINDS)
      .describe(
        'plan = top view; section = seen from `direction` with the objects nearer than cutAt removed; elevation = seen from `direction`, no cut; detail = plan of `window`, enlarged.',
      ),
    direction: z
      .enum(DIRECTIONS)
      .describe('Section / elevation: the side the viewer stands on (default south: looking north, east on the right).')
      .optional(),
    cutAt: z
      .number()
      .finite()
      .describe(
        'Section only: the cut on the viewing axis, mm (y for north / south, x for east / west). Default the middle of the drawing window.',
      )
      .optional(),
    window: z
      .object({ min: vec2('Window corner [x, y], mm.'), max: vec2('Opposite corner [x, y], mm.') })
      .describe('Detail only: the plan window to enlarge (min < max on both axes).')
      .optional(),
  })
  .describe('One view of the drawing sheet.');

/** A view as given: a bare view name or the full object. */
export const viewInputSchema = z.union([z.enum(VIEW_KINDS), viewSchema]);

export const graphicSchema = z
  .object({
    outline: z.boolean().describe('Draw each body as its outline (default).').optional(),
    single: z.boolean().describe('Draw the centreline only (single line).').optional(),
    doubleLineFromDn: z
      .number()
      .positive()
      .describe('Pipes of DN at or above this are drawn as outline (double line), smaller ones single line.')
      .optional(),
    hidden: z.boolean().describe('Dashed hidden-line style.').optional(),
    showHidden: z
      .boolean()
      .describe(
        'Draw the parts of the object hidden behind another drawn object dashed (layer DRW-<KIND>-HIDDEN); default they are removed.',
      )
      .optional(),
    centreLine: z.boolean().describe('Add a chain-dotted centre line along each body.').optional(),
    colour: z.enum(COLOURS).describe('Line colour (default black).').optional(),
  })
  .describe('How the objects of the rule are drawn.');

export const dimensionSchema = z
  .object({
    to: z
      .enum(DIMENSION_TARGETS)
      .describe(
        'Dimension each object in x and y to the nearest building grid line (grid) or the nearest other equipment centre (equipment_centres).',
      )
      .optional(),
    elevations: z
      .boolean()
      .describe('Add "CL EL +n" (runs: centreline) or "TOP EL +n" (other objects) elevation text per distinct level.')
      .optional(),
  })
  .describe('Dimension rule of the objects of the rule.');

export const ruleSchema = z.object({
  filter: z
    .object({
      kinds: z
        .array(z.string().min(1).max(MAX_KIND_LENGTH))
        .min(1)
        .max(MAX_KINDS)
        .describe(
          'Object kinds: pipe_run, duct_run, tray_run, support, equipment, member, column, beam, wall, slab, plate, footing, panel, door, window, grating, railing, ladder, steelStair, assembly ... (any building category; list_view_styles lists them)',
        ),
      properties: z
        .record(z.string(), scalarSchema)
        .describe('Keep only objects whose property (see label fields) equals the value.')
        .optional(),
    })
    .describe('Which objects the rule applies to.'),
  graphic: graphicSchema.optional(),
  label: z
    .union([z.string().min(1).max(MAX_TEMPLATE_LENGTH), z.array(z.string().min(1).max(MAX_TEMPLATE_LENGTH)).max(MAX_LABELS)])
    .describe('Label rule id(s) or inline template(s) such as "{tag}" or "EL {cl}".')
    .optional(),
  dimension: dimensionSchema.optional(),
});

export const paperSchema = z.enum(PAPER_SIZES);
export const borderSchema = z.enum(BORDERS);
export const reportsSchema = z.array(z.enum(REPORTS));
