/** Schema of `doc.systems.drawings` for load-time validation: shape, then references among styles / label rules. Dangling volumes are kept (the integrity check and the To Do List report them). Malformed slices are rejected, never repaired. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { PAPER_SIZES } from '@core/model/sheet';
import { orderErrors } from '../shared/orderErrors';
import { BORDERS, COLOURS, DIMENSION_TARGETS, DIRECTIONS, REPORTS, VIEW_KINDS } from './model';

const finite = z.number().finite();
const point2 = z.tuple([finite, finite]);
const point3 = z.tuple([finite, finite, finite]);
const scalar = z.union([z.string(), finite, z.boolean()]);

const viewSchema = z.object({
  view: z.enum(VIEW_KINDS),
  direction: z.enum(DIRECTIONS).optional(),
  cutAt: finite.optional(),
  window: z.object({ min: point2, max: point2 }).optional(),
});

const ruleSchema = z.object({
  filter: z.object({ kinds: z.array(z.string().max(60)).max(40), properties: z.record(z.string(), scalar).optional() }),
  graphic: z.object({
    outline: z.boolean().optional(),
    single: z.boolean().optional(),
    doubleLineFromDn: finite.positive().optional(),
    hidden: z.boolean().optional(),
    centreLine: z.boolean().optional(),
    colour: z.enum(COLOURS).optional(),
  }),
  label: z.array(z.string().max(120)).max(10).optional(),
  dimension: z.object({ to: z.enum(DIMENSION_TARGETS).optional(), elevations: z.boolean().optional() }).optional(),
});

const stamp = z.object({ hash: z.string(), min: point3, max: point3 });

const sourceSchema = z.union([
  z.object({ kind: z.literal('volume'), spaceId: z.string() }),
  z.object({
    kind: z.literal('query'),
    objectKind: z.string(),
    properties: z.record(z.string(), scalar).optional(),
    objectId: z.string(),
    objectTag: z.string(),
  }),
]);

const drawingSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  source: sourceSchema,
  viewStyle: z.string(),
  views: z.array(viewSchema).min(1).max(4),
  paper: z.enum(PAPER_SIZES),
  scale: finite.positive().optional(),
  border: z.enum(BORDERS),
  reports: z.array(z.enum(REPORTS)),
  margin: finite.nonnegative(),
  keyPlan: z.array(z.string()).max(500).optional(),
  contentHash: z.string(),
  svgHash: z.string(),
  revision: z.number().int().nonnegative(),
  clouds: z.array(z.object({ min: point3, max: point3 })),
  objects: z.record(z.string(), stamp),
});

const sliceSchema = z.object({
  version: z.literal(1),
  viewStyles: z.record(
    z.string(),
    z.object({ id: z.string(), rules: z.array(ruleSchema).max(40), defaultViews: z.array(viewSchema).max(4).optional() }),
  ),
  styleOrder: z.array(z.string()),
  labelRules: z.record(z.string(), z.object({ id: z.string(), template: z.string().min(1).max(120) })),
  labelRuleOrder: z.array(z.string()),
  drawings: z.record(z.string(), drawingSchema),
  drawingOrder: z.array(z.string()),
});

/** Errors of the raw `systems.drawings` value (empty when absent or valid). */
export function drawingsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.drawings');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const root = 'systems.drawings';
  return [
    ...orderErrors(root, 'viewStyle', slice.viewStyles, slice.styleOrder).map((error) => error.replace('viewStyleOrder', 'styleOrder')),
    ...orderErrors(root, 'labelRule', slice.labelRules, slice.labelRuleOrder),
    ...orderErrors(root, 'drawing', slice.drawings, slice.drawingOrder),
  ];
}
