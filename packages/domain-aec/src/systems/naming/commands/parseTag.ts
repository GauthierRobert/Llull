/** `parse_tag` (TR-SVC-14): read a tag with a grammar (or the rule of an object class, or every grammar) into its field values; total, with the failing position. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { MAX_TAG_LENGTH, NAMING_CLASSES } from '../bounds';
import { refuseNaming } from '../codes';
import { formatTag, parseTag as parse, type TagGrammar } from '../grammar';
import { allGrammars, getNaming, grammarOf } from '../model';

/**
 * @invariant pure query; total: a text that does not fit is data.ok false with the furthest position and the expected text, never a refusal
 * @failure unknown grammar, class without a rule -> NAM_GRAMMAR_UNKNOWN / NAM_CLASS_UNKNOWN
 */
export const parseTag = defineCommand({
  name: 'parse_tag',
  description:
    'Read a tag into the field values of a tag grammar (read-only). Give grammar (a built-in or project grammar id) or class (the grammar of that object class naming rule); with neither every grammar is tried and ' +
    'data.matches lists those that fit. data = { ok, grammar, values { field: text | number }, normalised (the tag written back from the values) } or, when it does not fit, ' +
    '{ ok: false, position (0-based character index of the furthest failure), expected, message }. Without grammar and class: { matches [{ grammar, values }], grammars [ids] }. Refusals: NAM_GRAMMAR_UNKNOWN, NAM_CLASS_UNKNOWN.',
  annotations: { readOnly: true },
  params: z.object({
    tag: z.string().max(MAX_TAG_LENGTH).describe('The tag text, e.g. "HS-0042" or "1LAB10AA001".'),
    grammar: z.string().optional().describe('Grammar id (built-in or define_tag_grammar).'),
    class: z.enum(NAMING_CLASSES).optional().describe('Object class whose naming-rule grammar reads the tag.'),
  }),
  run: (doc, params): CommandResult => {
    let chosen: TagGrammar | undefined;
    if (params.grammar !== undefined) {
      chosen = grammarOf(doc, params.grammar);
      if (chosen === undefined)
        return refuseNaming(doc, 'parse_tag', 'NAM_GRAMMAR_UNKNOWN', `no grammar "${params.grammar}"`, [], ['grammar']);
    } else if (params.class !== undefined) {
      const rule = getNaming(doc).rules[params.class];
      chosen = rule === undefined ? undefined : grammarOf(doc, rule.grammar);
      if (chosen === undefined)
        return refuseNaming(doc, 'parse_tag', 'NAM_CLASS_UNKNOWN', `object class ${params.class} has no naming rule`, [], ['class']);
    }
    if (chosen === undefined) {
      const matches = allGrammars(doc).flatMap((grammar) => {
        const parsed = parse(grammar, params.tag);
        return parsed.ok ? [{ grammar: grammar.id, values: parsed.values }] : [];
      });
      return {
        document: doc,
        summary: `parse_tag ${JSON.stringify(params.tag)}: ${matches.length === 0 ? 'no grammar fits' : `fits ${matches.map((match) => match.grammar).join(', ')}`}.`,
        affected: [],
        data: { ok: matches.length > 0, matches, grammars: allGrammars(doc).map((grammar) => grammar.id) },
      };
    }
    const parsed = parse(chosen, params.tag);
    if (!parsed.ok)
      return {
        document: doc,
        summary: `parse_tag ${JSON.stringify(params.tag)} with ${chosen.id}: does not fit - ${parsed.message}.`,
        affected: [],
        data: { ok: false, grammar: chosen.id, position: parsed.position, expected: parsed.expected, message: parsed.message },
      };
    return {
      document: doc,
      summary: `parse_tag ${JSON.stringify(params.tag)} with ${chosen.id}: ${Object.entries(parsed.values)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(', ')}.`,
      affected: [],
      data: {
        ok: true,
        grammar: chosen.id,
        values: parsed.values,
        normalised: (() => {
          const written = formatTag(chosen, parsed.values);
          return written.ok ? written.tag : null;
        })(),
      },
    };
  },
});
