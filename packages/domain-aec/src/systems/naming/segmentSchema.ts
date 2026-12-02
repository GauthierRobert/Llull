/** The zod schema of a grammar, shared by `define_tag_grammar` and the load-time slice validation. */

import { z } from '@core/commands/schema';
import {
  FIELD_NAME,
  GRAMMAR_ID,
  MAX_ENUM_VALUES,
  MAX_NUMBER_WIDTH,
  MAX_SEGMENTS,
  MAX_SEGMENT_TEXT,
  MAX_SEPARATOR,
  patternProblem,
} from './bounds';
import type { TagGrammar } from './grammar';

const name = z.string().regex(FIELD_NAME).describe('Field name: a letter then letters, digits or _ (at most 32), unique in the grammar.');

export const segmentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('literal').describe('Segment kind: literal.'),
    text: z.string().min(1).max(MAX_SEGMENT_TEXT).describe('Fixed text written as it is.'),
  }),
  z.object({
    kind: z.literal('enum').describe('Segment kind: enum.'),
    name,
    values: z.array(z.string().min(1).max(MAX_SEGMENT_TEXT)).min(1).max(MAX_ENUM_VALUES).describe('The allowed texts (no repeats).'),
  }),
  z.object({
    kind: z.literal('number').describe('Segment kind: number.'),
    name,
    width: z
      .number()
      .int()
      .min(1)
      .max(MAX_NUMBER_WIDTH)
      .optional()
      .describe('Zero-padded to exactly this many digits; omit for as many as needed.'),
    min: z.number().int().min(0).optional().describe('Smallest allowed number.'),
    max: z.number().int().min(0).optional().describe('Largest allowed number.'),
    sequence: z
      .boolean()
      .optional()
      .describe('true: this is the counting field (next free number). Default: the last number segment counts.'),
  }),
  z.object({
    kind: z.literal('reference').describe('Segment kind: reference.'),
    name,
    of: z.string().max(MAX_SEGMENT_TEXT).optional().describe('What the text refers to (area, system, pipe spec ...); documentation.'),
    pattern: z
      .string()
      .max(MAX_SEGMENT_TEXT * 2)
      .optional()
      .describe('Regular expression the text must match entirely, no capture groups. Default [A-Za-z0-9_.]+.'),
  }),
]);

export const grammarShape = {
  segments: z.array(segmentSchema).min(1).max(MAX_SEGMENTS).describe('Ordered segments of the tag.'),
  separator: z.string().max(MAX_SEPARATOR).optional().describe('Text written between consecutive segments (default none).'),
  description: z.string().max(200).optional().describe('One-line description.'),
};

export const grammarIdSchema = z.string().regex(GRAMMAR_ID).describe('Grammar id: a letter then letters, digits or _ (at most 32).');

/** Why `segments` cannot make a grammar, or null. */
export function grammarProblem(grammar: Pick<TagGrammar, 'segments'>): string | null {
  const names = new Set<string>();
  let sequences = 0;
  for (const [index, segment] of grammar.segments.entries()) {
    if (segment.kind === 'literal') continue;
    if (names.has(segment.name)) return `segments[${index}]: field ${segment.name} is used twice`;
    names.add(segment.name);
    if (segment.kind === 'enum' && new Set(segment.values).size !== segment.values.length) return `segments[${index}]: enum values repeat`;
    if (segment.kind === 'reference' && segment.pattern !== undefined) {
      const problem = patternProblem(segment.pattern);
      if (problem !== null) return `segments[${index}].pattern: ${problem}`;
    }
    if (segment.kind === 'number') {
      if (segment.sequence === true) sequences += 1;
      if (segment.min !== undefined && segment.max !== undefined && segment.min > segment.max)
        return `segments[${index}]: min is above max`;
    }
  }
  if (names.size === 0) return 'the grammar has no field (every tag would be the same)';
  return sequences > 1 ? 'at most one number segment may be the sequence' : null;
}
