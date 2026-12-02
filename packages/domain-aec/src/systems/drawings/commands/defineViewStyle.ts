/** `define_view_style` (FR-S3P-35): rules per object class with graphic, label and dimension rules. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { isInlineTemplate, templateProblem } from '../fields';
import { getDrawings, withDrawings, type StyleRule } from '../model';
import { ruleSchema, viewInputSchema } from '../schemas';
import { RULE_ID } from './defineLabelRule';
import { normaliseViews } from './shared';
import { MAX_ID_LENGTH, MAX_RULES, MAX_VIEWS } from '../limits';

/**
 * @affects systems.drawings.viewStyles[id] (created or replaced)
 * @invariant a rule applies to the objects of its filter kinds (and equal properties); the first matching rule gives the graphic, every matching rule adds its labels and dimensions; objects no rule matches are not drawn; redefining a style makes its drawings out of date
 * @failure no kinds / single with outline -> DRW_STYLE_INVALID; unknown label rule -> DRW_LABEL_RULE_UNKNOWN; bad inline template -> DRW_LABEL_UNKNOWN_FIELD / DRW_LABEL_SYNTAX; bad default view -> DRW_VIEW_INVALID
 */
export const defineViewStyle = defineCommand({
  name: 'define_view_style',
  description:
    'Define (or replace) a view style: rules per object class. Each rule = filter { kinds (pipe_run, duct_run, tray_run, support, equipment, member, column, beam, wall ... see list_view_styles), properties? (equal values) }, ' +
    'graphic { outline | single | doubleLineFromDn (pipes of DN at or above are outlined = double line, smaller single line) | hidden | centreLine | colour }, ' +
    'label (a label rule id from define_label_rule, an inline template such as "{tag}", or a list of them) and dimension { to grid | equipment_centres (x / y dimensions of each object to the nearest grid line / other equipment centre), elevations (CL EL / TOP EL texts) }. ' +
    'Objects no rule matches are not drawn. defaultViews (plan / section / elevation / detail) are used by create_*_drawings when they give no views. A style with the id of a delivered one (list_view_styles) replaces it in this document. Returns data.style { id, rules }.',
  params: z.object({
    id: z.string().regex(RULE_ID).max(MAX_ID_LENGTH).describe('Style id, e.g. "piping_plan_a1".'),
    rules: z.array(ruleSchema).min(1).max(MAX_RULES).describe('Rules in priority order.'),
    defaultViews: z
      .array(viewInputSchema)
      .min(1)
      .max(MAX_VIEWS)
      .describe('Views of a drawing made with this style when none are given (default: plan).')
      .optional(),
  }),
  run: (doc, { id, rules, defaultViews }): CommandResult => {
    const fail = (code: string, message: string, path: string): CommandResult =>
      refuseDrawings(doc, 'define_view_style', code, message, [id], [path]);
    const slice = getDrawings(doc);
    const stored: StyleRule[] = [];
    for (const [index, rule] of rules.entries()) {
      const where = `rules[${index}]`;
      if (rule.graphic?.single === true && rule.graphic.outline === true)
        return fail('DRW_STYLE_INVALID', `${where}: graphic is both single and outline`, `${where}.graphic`);
      const labels = rule.label === undefined ? undefined : typeof rule.label === 'string' ? [rule.label] : rule.label;
      for (const reference of labels ?? []) {
        if (isInlineTemplate(reference)) {
          const problem = templateProblem(reference);
          if (problem !== null) return fail(problem.code, `${where}.label: ${problem.message}`, `${where}.label`);
        } else if (!Object.hasOwn(slice.labelRules, reference))
          return fail('DRW_LABEL_RULE_UNKNOWN', `${where}.label: no label rule "${reference}"`, `${where}.label`);
      }
      stored.push({
        filter: {
          kinds: [...new Set(rule.filter.kinds)],
          ...(rule.filter.properties === undefined ? {} : { properties: rule.filter.properties }),
        },
        graphic: rule.graphic ?? {},
        ...(labels === undefined ? {} : { label: labels }),
        ...(rule.dimension === undefined ? {} : { dimension: rule.dimension }),
      });
    }
    const views = defaultViews === undefined ? undefined : normaliseViews(defaultViews);
    if (typeof views === 'string') return fail('DRW_VIEW_INVALID', `defaultViews: ${views}`, 'defaultViews');
    const replaced = Object.hasOwn(slice.viewStyles, id);
    const style = { id, rules: stored, ...(views === undefined ? {} : { defaultViews: views }) };
    return {
      document: withDrawings(doc, {
        ...slice,
        viewStyles: { ...slice.viewStyles, [id]: style },
        styleOrder: replaced ? slice.styleOrder : [...slice.styleOrder, id],
      }),
      summary: `${replaced ? 'Replaced' : 'Defined'} view style ${id}: ${stored.length} rule(s) for ${[...new Set(stored.flatMap((rule) => rule.filter.kinds))].join(', ')}.`,
      affected: [id],
      data: { style, replaced },
    };
  },
});
