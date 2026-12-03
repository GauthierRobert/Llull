/** `define_tag_grammar` (TR-SVC-14, gap 12 S3P-REF-05): define a tag grammar and / or bind a grammar to an object class as its naming rule. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { BUILTIN_GRAMMARS } from '../builtin';
import { MAX_GRAMMARS, MAX_RULE_VALUES, NAMING_CLASSES, type NamingClass } from '../bounds';
import { refuseNaming } from '../codes';
import { formatTag, valueProblem, type TagGrammar } from '../grammar';
import { getNaming, grammarOf, withNaming, type NamingRule } from '../model';
import { grammarIdSchema, grammarProblem, grammarShape } from '../segmentSchema';

/**
 * @affects systems.naming.grammars[id] (a new or replaced project grammar) and / or systems.naming.rules[class] (the naming rule of an object class); nothing else
 * @invariant built-in grammars (iso81346, kks, lineNumber, room, cable, support, duct, tray, drawing) are never stored or replaced; a rule names an existing grammar and its fixed values fit that grammar's segments; the commands that create or copy objects of the class take their tag from the rule
 * @failure invalid grammar -> NAM_GRAMMAR_INVALID; built-in id -> NAM_BUILTIN_LOCKED; unknown grammar / class -> NAM_GRAMMAR_UNKNOWN / NAM_CLASS_UNKNOWN; a value that does not fit -> NAM_VALUES_INVALID; document unchanged
 */
export const defineTagGrammar = defineCommand({
  name: 'define_tag_grammar',
  description:
    'Define a tag grammar (an ordered list of segments: literal text, enum, number, reference; joined by a separator) and / or bind a grammar to an object class as its NAMING RULE. ' +
    'A rule makes new and copied objects of the class (equipment, line, support, trapeze, space, duct, tray, cable, drawing, room, member) take their tag from the grammar (applied by place_supports, place_trapeze, attach_space, add_cable_tray, the drawing creation commands and every copy; the other create commands take explicit tags): the counting number ' +
    'segment (the one marked sequence, else the last number) gets the next free number among the tags in use that agree on the other fields; the other fields come from `values` of the rule. ' +
    'Give segments (+ id) to define a project grammar; builtin to bind a built-in one (iso81346, kks, lineNumber, room, cable, support, duct, tray, drawing); class (+ id or builtin) to bind it. ' +
    'Segments: { kind: "literal", text } | { kind: "enum", name, values } | { kind: "number", name, width?, min?, max?, sequence? } (zero-padded to width) | { kind: "reference", name, of?, pattern? } (text of another object, e.g. an area). ' +
    'Examples: support HS-0001 = [literal HS, number sequence width 4] with separator "-"; duct D-SA-001. Returns data = { grammar, class, rule, builtin }. ' +
    'Refusals: NAM_GRAMMAR_INVALID, NAM_BUILTIN_LOCKED, NAM_GRAMMAR_UNKNOWN, NAM_CLASS_UNKNOWN, NAM_VALUES_INVALID. Next: parse_tag, retag_objects.',
  params: z.object({
    id: grammarIdSchema
      .optional()
      .describe('Grammar id to define or to bind (default: the builtin name, or the class name for a new grammar).'),
    segments: grammarShape.segments.optional().describe('Segments of a new project grammar (omit to only bind an existing grammar).'),
    separator: grammarShape.separator,
    description: grammarShape.description,
    builtin: z
      .enum(Object.keys(BUILTIN_GRAMMARS) as [string, ...string[]])
      .optional()
      .describe('Name of a built-in grammar to bind to `class`.'),
    class: z
      .enum(NAMING_CLASSES)
      .optional()
      .describe('Object class whose naming rule this is (new and copied objects of the class are tagged by it).'),
    values: z
      .record(z.string(), z.union([z.string(), z.number().finite()]))
      .optional()
      .describe('Fixed values of the non-counting fields of the rule, e.g. { system: "SA" } for ducts.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, paths: string[] = []): CommandResult =>
      refuseNaming(doc, 'define_tag_grammar', code, message, [], paths);
    const slice = getNaming(doc);
    let grammarId: string | undefined = params.builtin ?? params.id;
    let stored = slice;
    if (params.segments !== undefined) {
      if (params.builtin !== undefined) return fail('NAM_GRAMMAR_INVALID', 'give segments or builtin, not both', ['builtin']);
      grammarId = params.id ?? params.class;
      if (grammarId === undefined) return fail('NAM_GRAMMAR_INVALID', 'a new grammar needs an id (or a class to name it after)', ['id']);
      if (Object.hasOwn(BUILTIN_GRAMMARS, grammarId)) return fail('NAM_BUILTIN_LOCKED', `${grammarId} is a built-in grammar`, ['id']);
      const grammar: TagGrammar = {
        id: grammarId,
        segments: params.segments,
        ...(params.separator === undefined ? {} : { separator: params.separator }),
        ...(params.description === undefined ? {} : { description: params.description }),
      };
      const problem = grammarProblem(grammar);
      if (problem !== null) return fail('NAM_GRAMMAR_INVALID', problem, ['segments']);
      const replaced = Object.hasOwn(slice.grammars, grammarId);
      if (!replaced && slice.grammarOrder.length >= MAX_GRAMMARS)
        return fail('NAM_GRAMMAR_INVALID', `more than ${MAX_GRAMMARS} grammars`, ['id']);
      stored = {
        ...slice,
        grammars: { ...slice.grammars, [grammarId]: grammar },
        grammarOrder: replaced ? slice.grammarOrder : [...slice.grammarOrder, grammarId],
      };
    } else if (params.class === undefined)
      return fail('NAM_GRAMMAR_INVALID', 'give segments to define a grammar and / or class to bind one', ['segments']);
    if (grammarId === undefined) return fail('NAM_GRAMMAR_UNKNOWN', 'name the grammar to bind with id or builtin', ['id']);
    const next = withNaming(doc, stored);
    const grammar = grammarOf(next, grammarId);
    if (grammar === undefined) return fail('NAM_GRAMMAR_UNKNOWN', `no grammar "${grammarId}"`, ['id']);
    let rule: NamingRule | undefined;
    let objectClass: NamingClass | undefined;
    if (params.class !== undefined) {
      objectClass = params.class;
      const values = params.values ?? {};
      if (Object.keys(values).length > MAX_RULE_VALUES)
        return fail('NAM_VALUES_INVALID', `more than ${MAX_RULE_VALUES} values`, ['values']);
      for (const [name, value] of Object.entries(values)) {
        const segment = grammar.segments.find((candidate) => candidate.kind !== 'literal' && candidate.name === name);
        if (segment === undefined || segment.kind === 'literal')
          return fail('NAM_VALUES_INVALID', `grammar ${grammarId} has no field ${name}`, [`values.${name}`]);
        const problem = valueProblem(segment, value);
        if (problem !== null) return fail('NAM_VALUES_INVALID', problem, [`values.${name}`]);
      }
      rule = { grammar: grammarId, values };
      stored = { ...stored, rules: { ...stored.rules, [objectClass]: rule } };
    } else if (params.values !== undefined) return fail('NAM_VALUES_INVALID', 'values belong to a rule: give class', ['values']);
    const document = withNaming(doc, stored);
    return {
      document,
      summary: `define_tag_grammar: ${params.segments === undefined ? 'bound' : 'defined'} grammar ${grammarId}${objectClass === undefined ? '' : ` as the naming rule of ${objectClass}`}; e.g. ${exampleOf(grammar, rule)}.`,
      affected: [],
      data: { grammar: grammarId, class: objectClass ?? null, rule: rule ?? null, builtin: Object.hasOwn(BUILTIN_GRAMMARS, grammarId) },
    };
  },
});

/** A tag of the grammar built from the rule values, the first enum member, the lowest number and `AAA` for text; a placeholder text when that does not fit. */
function exampleOf(grammar: TagGrammar, rule: NamingRule | undefined): string {
  const values: Record<string, string | number> = { ...rule?.values };
  for (const segment of grammar.segments) {
    if (segment.kind === 'literal' || segment.name in values) continue;
    values[segment.name] =
      segment.kind === 'enum'
        ? (segment.values[0] as string)
        : segment.kind === 'number'
          ? segment.min === undefined
            ? 1
            : segment.min
          : 'AAA';
  }
  const formatted = formatTag(grammar, values);
  return formatted.ok
    ? formatted.tag
    : `<${grammar.segments.map((segment) => (segment.kind === 'literal' ? segment.text : segment.name)).join(grammar.separator ?? '')}>`;
}
