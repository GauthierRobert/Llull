/** Load-time validation of `doc.systems.naming`: shape (the schema of the command), grammar rules, order lists, and rules naming existing grammars whose values fit them. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { own } from '../shared/own';
import { BUILTIN_GRAMMARS } from './builtin';
import { MAX_GRAMMARS, MAX_RULE_VALUES, NAMING_CLASSES } from './bounds';
import { valueProblem } from './grammar';
import { grammarIdSchema, grammarProblem, grammarShape } from './segmentSchema';

const grammarSchema = z.object({ id: grammarIdSchema, ...grammarShape });
const ruleSchema = z.object({ grammar: z.string(), values: z.record(z.string(), z.union([z.string(), z.number().finite()])) });

const sliceSchema = z.object({
  version: z.literal(1),
  grammars: z.record(z.string(), grammarSchema),
  grammarOrder: z.array(z.string()).max(MAX_GRAMMARS),
  rules: z.partialRecord(z.enum(NAMING_CLASSES), ruleSchema),
});

/** Errors of the raw `systems.naming` value (empty when absent or valid). */
export function namingErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.naming');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const errors = orderErrors('systems.naming', 'grammar', slice.grammars, slice.grammarOrder);
  for (const [id, grammar] of Object.entries(slice.grammars)) {
    if (Object.hasOwn(BUILTIN_GRAMMARS, id)) errors.push(`systems.naming.grammars.${id}: a built-in grammar id`);
    const problem = grammarProblem(grammar);
    if (problem !== null) errors.push(`systems.naming.grammars.${id}: ${problem}`);
  }
  for (const [klass, rule] of Object.entries(slice.rules)) {
    if (rule === undefined) continue;
    const grammar = own(BUILTIN_GRAMMARS, rule.grammar) ?? own(slice.grammars, rule.grammar);
    if (grammar === undefined) {
      errors.push(`systems.naming.rules.${klass}.grammar: no grammar ${rule.grammar}`);
      continue;
    }
    if (Object.keys(rule.values).length > MAX_RULE_VALUES)
      errors.push(`systems.naming.rules.${klass}.values: more than ${MAX_RULE_VALUES} values`);
    for (const [name, value] of Object.entries(rule.values)) {
      const segment = grammar.segments.find((candidate) => candidate.kind !== 'literal' && candidate.name === name);
      if (segment === undefined || segment.kind === 'literal')
        errors.push(`systems.naming.rules.${klass}.values.${name}: grammar ${rule.grammar} has no such field`);
      else {
        const problem = valueProblem(segment, value);
        if (problem !== null) errors.push(`systems.naming.rules.${klass}.values.${name}: ${problem}`);
      }
    }
  }
  return errors;
}
