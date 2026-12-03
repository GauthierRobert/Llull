/**
 * Tag grammars (TR-SVC-14): ordered segments (literal, enum, number, reference) joined by a separator. `formatTag` and `parseTag` are inverse: a formatted tag
 * parses back to its values, and parsing is total (a text that does not fit is an error with the position and what was expected, never an exception).
 * @invariant pure; parse backtracks over enum values and digit / reference lengths under a step budget
 */

import { MAX_TAG_LENGTH } from './bounds';

export interface LiteralSegment {
  readonly kind: 'literal';
  readonly text: string;
}
export interface EnumSegment {
  readonly kind: 'enum';
  readonly name: string;
  readonly values: readonly string[];
}
export interface NumberSegment {
  readonly kind: 'number';
  readonly name: string;
  /** Zero-padded to exactly this many digits; absent = as many digits as the number needs. */
  readonly width?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  /** The counting field: `next_tag` / naming rules take the next free number here. Absent on every segment = the last number segment counts. */
  readonly sequence?: boolean | undefined;
}
export interface ReferenceSegment {
  readonly kind: 'reference';
  readonly name: string;
  /** What the text refers to (a class or a tag family such as `area`, `system`); documentation, the value is the referenced text. */
  readonly of?: string | undefined;
  /** Regular expression source the text must match entirely (no capture groups); default letters, digits, `_` and `.`. */
  readonly pattern?: string | undefined;
}
export type Segment = LiteralSegment | EnumSegment | NumberSegment | ReferenceSegment;

export interface TagGrammar {
  readonly id: string;
  readonly description?: string | undefined;
  readonly segments: readonly Segment[];
  /** Written between consecutive segments (default none). */
  readonly separator?: string | undefined;
}

export type TagValue = string | number;
export type TagValues = Readonly<Record<string, TagValue>>;

export type Formatted =
  | { readonly ok: true; readonly tag: string }
  | { readonly ok: false; readonly field: string; readonly message: string };
export type Parsed =
  | { readonly ok: true; readonly values: TagValues }
  | { readonly ok: false; readonly position: number; readonly expected: string; readonly message: string };

const DEFAULT_REFERENCE = '[A-Za-z0-9_.]+';
const STEP_BUDGET = 50_000;

export const fieldSegments = (grammar: TagGrammar): Array<Exclude<Segment, LiteralSegment>> =>
  grammar.segments.filter((segment): segment is Exclude<Segment, LiteralSegment> => segment.kind !== 'literal');

/** The counting number segment: the one marked `sequence`, else the last number segment, else undefined. */
export function sequenceSegment(grammar: TagGrammar): NumberSegment | undefined {
  const numbers = grammar.segments.filter((segment): segment is NumberSegment => segment.kind === 'number');
  return numbers.find((segment) => segment.sequence === true) ?? numbers.at(-1);
}

function formatSegment(segment: Segment, value: TagValue | undefined): Formatted {
  if (segment.kind === 'literal') return { ok: true, tag: segment.text };
  const field = segment.name;
  if (value === undefined) return { ok: false, field, message: `no value for ${field}` };
  if (segment.kind === 'enum')
    return segment.values.includes(String(value))
      ? { ok: true, tag: String(value) }
      : { ok: false, field, message: `${field} ${JSON.stringify(value)} is not one of ${segment.values.join(', ')}` };
  if (segment.kind === 'reference') {
    const text = String(value);
    return new RegExp(`^(?:${segment.pattern ?? DEFAULT_REFERENCE})$`).test(text)
      ? { ok: true, tag: text }
      : { ok: false, field, message: `${field} ${JSON.stringify(text)} does not match ${segment.pattern ?? DEFAULT_REFERENCE}` };
  }
  const number = typeof value === 'number' ? value : /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(number) || number < 0)
    return { ok: false, field, message: `${field} ${JSON.stringify(value)} is not a non-negative integer` };
  if (segment.min !== undefined && number < segment.min) return { ok: false, field, message: `${field} ${number} is below ${segment.min}` };
  if (segment.max !== undefined && number > segment.max) return { ok: false, field, message: `${field} ${number} is above ${segment.max}` };
  const digits = String(number);
  if (segment.width !== undefined && digits.length > segment.width)
    return { ok: false, field, message: `${field} ${number} needs more than ${segment.width} digits` };
  return { ok: true, tag: segment.width === undefined ? digits : digits.padStart(segment.width, '0') };
}

/** Why `value` cannot fill `segment` (null when it can). */
export function valueProblem(segment: Exclude<Segment, LiteralSegment>, value: TagValue): string | null {
  const written = formatSegment(segment, value);
  return written.ok ? null : written.message;
}

/** The tag of `values` in `grammar`, or the first field that cannot be written. */
export function formatTag(grammar: TagGrammar, values: TagValues): Formatted {
  const parts: string[] = [];
  for (const segment of grammar.segments) {
    const written = formatSegment(segment, segment.kind === 'literal' ? undefined : values[segment.name]);
    if (!written.ok) return written;
    parts.push(written.tag);
  }
  const tag = parts.join(grammar.separator ?? '');
  return tag.length > MAX_TAG_LENGTH
    ? { ok: false, field: '', message: `the tag is longer than ${MAX_TAG_LENGTH} characters` }
    : { ok: true, tag };
}

interface Attempt {
  readonly position: number;
  readonly expected: string;
}

/** Lengths of the text at `position` the segment can take, longest first. */
function candidates(segment: Segment, text: string, position: number): number[] {
  const rest = text.slice(position);
  if (segment.kind === 'literal') return rest.startsWith(segment.text) ? [segment.text.length] : [];
  if (segment.kind === 'enum')
    return [...new Set(segment.values.filter((value) => rest.startsWith(value)).map((value) => value.length))].sort((a, b) => b - a);
  if (segment.kind === 'number') {
    const digits = /^\d*/.exec(rest);
    const run = digits === null ? 0 : digits[0].length;
    if (segment.width !== undefined) return run >= segment.width ? [segment.width] : [];
    return Array.from({ length: run }, (_, index) => run - index);
  }
  const source = segment.pattern ?? DEFAULT_REFERENCE;
  const sticky = new RegExp(`(?:${source})`, 'y');
  sticky.lastIndex = position;
  const greedy = sticky.exec(text);
  const upper = source.includes('|') ? rest.length : greedy === null ? 0 : greedy[0].length;
  const matcher = new RegExp(`^(?:${source})$`);
  const lengths: number[] = [];
  for (let length = upper; length >= 1; length -= 1) if (matcher.test(rest.slice(0, length))) lengths.push(length);
  return lengths;
}

const describe = (segment: Segment): string =>
  segment.kind === 'literal'
    ? `"${segment.text}"`
    : segment.kind === 'enum'
      ? `${segment.name} (${segment.values.join(' | ')})`
      : segment.kind === 'number'
        ? `${segment.name} (${segment.width === undefined ? 'digits' : `${segment.width} digits`})`
        : `${segment.name} (${segment.pattern ?? DEFAULT_REFERENCE})`;

function valueOf(segment: Segment, text: string): TagValue | undefined {
  if (segment.kind === 'literal') return undefined;
  if (segment.kind === 'number') {
    const number = Number(text);
    return (segment.min !== undefined && number < segment.min) || (segment.max !== undefined && number > segment.max) ? undefined : number;
  }
  return text;
}

/** Reads `text` as a tag of `grammar`: the values, or the furthest position that failed and what was expected there. */
export function parseTag(grammar: TagGrammar, text: string): Parsed {
  if (text.length > MAX_TAG_LENGTH)
    return { ok: false, position: MAX_TAG_LENGTH, expected: 'end of tag', message: `the tag is longer than ${MAX_TAG_LENGTH} characters` };
  const separator = grammar.separator ?? '';
  let furthest: Attempt = { position: 0, expected: describe(grammar.segments[0] ?? { kind: 'literal', text: '' }) };
  let steps = 0;
  const fail = (position: number, expected: string): void => {
    if (position >= furthest.position) furthest = { position, expected };
  };
  const walk = (index: number, position: number, values: Record<string, TagValue>): Record<string, TagValue> | null => {
    steps += 1;
    if (steps > STEP_BUDGET) return null;
    const segment = grammar.segments[index];
    if (segment === undefined) {
      if (position === text.length) return values;
      fail(position, 'end of tag');
      return null;
    }
    let start = position;
    if (index > 0 && separator !== '') {
      if (!text.startsWith(separator, position)) {
        fail(position, `"${separator}"`);
        return null;
      }
      start += separator.length;
    }
    const lengths = candidates(segment, text, start);
    if (lengths.length === 0) fail(start, describe(segment));
    for (const length of lengths) {
      const value = valueOf(segment, text.slice(start, start + length));
      if (value === undefined && segment.kind !== 'literal') {
        fail(start, describe(segment));
        continue;
      }
      const next = segment.kind === 'literal' || value === undefined ? values : { ...values, [segment.name]: value };
      const done = walk(index + 1, start + length, next);
      if (done !== null) return done;
    }
    return null;
  };
  const values = walk(0, 0, {});
  if (values !== null) return { ok: true, values };
  const where =
    furthest.position >= text.length
      ? 'end of text'
      : `position ${furthest.position} ("${text.slice(furthest.position, furthest.position + 8)}")`;
  return {
    ok: false,
    position: furthest.position,
    expected: furthest.expected,
    message: `${JSON.stringify(text)}: expected ${furthest.expected} at ${where}`,
  };
}

/**
 * The tag with the next free number of the counting segment: `fixed` fixes the other fields (the tags already in use that agree with it on every given field
 * are counted); `taken` = the tags in use. Null with a problem when the grammar has no number segment or a field has no value.
 */
export function nextTag(
  grammar: TagGrammar,
  fixed: TagValues,
  taken: Iterable<string>,
): { readonly tag: string; readonly values: TagValues } | { readonly problem: string } {
  const counter = sequenceSegment(grammar);
  if (counter === undefined) return { problem: `grammar ${grammar.id} has no number segment to count` };
  let highest = counter.min === undefined ? 0 : counter.min - 1;
  for (const text of taken) {
    const parsed = parseTag(grammar, text);
    if (!parsed.ok) continue;
    const agrees = Object.entries(fixed).every(([name, value]) => name === counter.name || String(parsed.values[name]) === String(value));
    const own = parsed.values[counter.name];
    if (agrees && typeof own === 'number' && own > highest) highest = own;
  }
  const values = { ...fixed, [counter.name]: highest + 1 };
  const formatted = formatTag(grammar, values);
  return formatted.ok ? { tag: formatted.tag, values } : { problem: formatted.message };
}
