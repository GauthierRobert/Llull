/** `define_label_rule` (FR-S3P-35): a named label template over the properties of drawn objects. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { LABEL_FIELDS, templateFields, templateProblem } from '../fields';
import { getDrawings, withDrawings } from '../model';
import { MAX_ID_LENGTH, MAX_TEMPLATE_LENGTH } from '../limits';

export const RULE_ID = /^[A-Za-z0-9_.-]+$/;

/**
 * @affects systems.drawings.labelRules[id] (created or replaced)
 * @invariant a template is literal text with {field} placeholders over the label fields; redefining an id changes the labels of every drawing that uses it (they become out of date)
 * @failure unknown {field} -> DRW_LABEL_UNKNOWN_FIELD; stray / nested brace, empty or over 120 characters -> DRW_LABEL_SYNTAX
 */
export const defineLabelRule = defineCommand({
  name: 'define_label_rule',
  description:
    `Define (or replace) a label rule: a template of literal text and {field} placeholders over the properties of a drawn object, e.g. "{lineNumber}", "EL {cl}", "{tag}". Fields: ${LABEL_FIELDS.join(', ')} ` +
    '(cl = centreline levels of the horizontal runs in the view, "+2500"; top / bottom = highest / lowest level; lineNumber, dn, spec, service on pipe runs; system, type on ducts and trays; name, weight on equipment). ' +
    'An object that lacks a field of the template gets no label from it. Use the id in the label of a define_view_style rule. An unknown field is refused (DRW_LABEL_UNKNOWN_FIELD). Returns data.rule { id, template, fields }.',
  params: z.object({
    id: z.string().regex(RULE_ID).max(MAX_ID_LENGTH).describe('Rule id: letters, digits, "_", "-", ".", e.g. "line".'),
    template: z.string().min(1).max(MAX_TEMPLATE_LENGTH).describe('Template, e.g. "{lineNumber}" or "CL EL {cl}".'),
  }),
  run: (doc, { id, template }): CommandResult => {
    const problem = templateProblem(template);
    if (problem !== null) return refuseDrawings(doc, 'define_label_rule', problem.code, problem.message, [id], ['template']);
    const slice = getDrawings(doc);
    const replaced = Object.hasOwn(slice.labelRules, id);
    return {
      document: withDrawings(doc, {
        ...slice,
        labelRules: { ...slice.labelRules, [id]: { id, template } },
        labelRuleOrder: replaced ? slice.labelRuleOrder : [...slice.labelRuleOrder, id],
      }),
      summary: `${replaced ? 'Replaced' : 'Defined'} label rule ${id}: "${template}".`,
      affected: [id],
      data: { rule: { id, template, fields: templateFields(template) }, replaced },
    };
  },
});
