/** Schema of `doc.systems.drawings` for load-time validation: shape, then references among styles / label rules. Dangling volumes are kept (the integrity check and the To Do List report them). Malformed slices are rejected, never repaired. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { PAPER_SIZES } from '@core/model/sheet';
import { orderErrors } from '../shared/orderErrors';
import { BORDERS, COLOURS, DIMENSION_TARGETS, DIRECTIONS, REPORTS, VIEW_KINDS } from './model';
import { isInlineTemplate, templateProblem } from './fields';
import { resolveStyle } from './styles';
import { viewProblem } from './views';
import type { DrawingsSlice } from './model';
import { MAX_KEY_PLAN, MAX_KIND_LENGTH, MAX_KINDS, MAX_LABELS, MAX_RULES, MAX_TEMPLATE_LENGTH, MAX_VIEWS } from './limits';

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
  filter: z.object({ kinds: z.array(z.string().max(MAX_KIND_LENGTH)).max(MAX_KINDS), properties: z.record(z.string(), scalar).optional() }),
  graphic: z.object({
    outline: z.boolean().optional(),
    single: z.boolean().optional(),
    doubleLineFromDn: finite.positive().optional(),
    hidden: z.boolean().optional(),
    showHidden: z.boolean().optional(),
    centreLine: z.boolean().optional(),
    colour: z.enum(COLOURS).optional(),
  }),
  label: z.array(z.string().max(MAX_TEMPLATE_LENGTH)).max(MAX_LABELS).optional(),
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
  views: z.array(viewSchema).min(1).max(MAX_VIEWS),
  paper: z.enum(PAPER_SIZES),
  scale: finite.positive().optional(),
  border: z.enum(BORDERS),
  reports: z.array(z.enum(REPORTS)),
  margin: finite.nonnegative(),
  keyPlan: z.array(z.string()).max(MAX_KEY_PLAN).optional(),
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
    z.object({ id: z.string(), rules: z.array(ruleSchema).max(MAX_RULES), defaultViews: z.array(viewSchema).max(MAX_VIEWS).optional() }),
  ),
  styleOrder: z.array(z.string()),
  labelRules: z.record(z.string(), z.object({ id: z.string(), template: z.string().min(1).max(MAX_TEMPLATE_LENGTH) })),
  labelRuleOrder: z.array(z.string()),
  drawings: z.record(z.string(), drawingSchema),
  drawingOrder: z.array(z.string()),
});

type Slice = z.infer<typeof sliceSchema>;

/** What the commands refuse, refused at load too: label references, inline templates, graphic mixes, view windows, duplicate drawing names, unknown view styles. */
function referenceErrors(slice: Slice, root: string): string[] {
  const errors: string[] = [];
  for (const rule of Object.values(slice.labelRules)) {
    const problem = templateProblem(rule.template);
    if (problem !== null) errors.push(`${root}.labelRules.${rule.id}.template: ${problem.message}`);
  }
  for (const style of Object.values(slice.viewStyles)) {
    style.rules.forEach((rule, index) => {
      const path = `${root}.viewStyles.${style.id}.rules.${index}`;
      if (rule.graphic.single === true && rule.graphic.outline === true) errors.push(`${path}.graphic: both single and outline`);
      for (const reference of rule.label ?? []) {
        const problem = isInlineTemplate(reference) ? templateProblem(reference) : null;
        if (problem !== null) errors.push(`${path}.label: ${problem.message}`);
        else if (!isInlineTemplate(reference) && !Object.hasOwn(slice.labelRules, reference))
          errors.push(`${path}.label: label rule ${reference} does not exist`);
      }
    });
    (style.defaultViews ?? []).forEach((view, index) => {
      const problem = viewProblem(view);
      if (problem !== null) errors.push(`${root}.viewStyles.${style.id}.defaultViews.${index}: ${problem}`);
    });
  }
  const names = new Set<string>();
  for (const drawing of Object.values(slice.drawings)) {
    const path = `${root}.drawings.${drawing.id}`;
    if (names.has(drawing.name)) errors.push(`${path}.name: duplicate drawing name ${drawing.name}`);
    names.add(drawing.name);
    if (resolveStyle(slice as unknown as DrawingsSlice, drawing.viewStyle) === undefined)
      errors.push(`${path}.viewStyle: view style ${drawing.viewStyle} does not exist`);
    drawing.views.forEach((view, index) => {
      const problem = viewProblem(view);
      if (problem !== null) errors.push(`${path}.views.${index}: ${problem}`);
    });
  }
  return errors;
}

/** Errors of the raw `systems.drawings` value (empty when absent or valid). */
export function drawingsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.drawings');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const root = 'systems.drawings';
  return [
    ...referenceErrors(slice, root),
    ...orderErrors(root, 'viewStyle', slice.viewStyles, slice.styleOrder).map((error) => error.replace('viewStyleOrder', 'styleOrder')),
    ...orderErrors(root, 'labelRule', slice.labelRules, slice.labelRuleOrder),
    ...orderErrors(root, 'drawing', slice.drawings, slice.drawingOrder),
  ];
}
