/**
 * ISO 10303-21 reader for the IFC / STEP physical files llull checks and summarises (plant 08 DAT §5.12): header schema, `#n=ENTITY(args);` records, strings
 * ('' and the `\X2\` escapes), nested lists, typed values (`IFCMASSMEASURE(5.)` is the list `['IFCMASSMEASURE', '5.']`), enumerations, `$`, `*` and the
 * reference closure of the file. Built on the one-pass record scanner of `step21/records.ts`; promoted from the tokenizer of the production IFC oracle.
 * @invariant pure; linear in the text; size, entity and nesting limits refuse with an error entry, never an exception; strings keep their quotes
 */

import { unescapeStep } from './step21/decode';
import { entityName, parseRecords } from './step21/records';

export type StepValue = string | StepValue[];

export interface StepEntity {
  readonly id: number;
  readonly type: string;
  readonly args: StepValue[];
}

export interface StepFile {
  /** First schema named by `FILE_SCHEMA` (`IFC4`, `IFC4X3_ADD2`), '' when the header has none. */
  readonly schema: string;
  readonly entities: Map<number, StepEntity>;
  /** Structure errors, at most `MAX_STEP_ERRORS` (an empty list means the file is well-formed). */
  readonly errors: string[];
}

const MAX_STEP_TEXT = 400_000_000;
const MAX_STEP_ENTITIES = 4_000_000;
export const MAX_STEP_ERRORS = 200;
const MAX_STEP_DEPTH = 64;

const SCHEMA = /FILE_SCHEMA\s{0,64}\(\s{0,64}\(\s{0,64}'([^']{1,128})'/;

/** Argument list of a record body (the text between the outer parentheses); null when nesting is deeper than `MAX_STEP_DEPTH`. */
function argumentsOf(text: string): StepValue[] | null {
  const root: StepValue[] = [];
  const stack: StepValue[][] = [root];
  let tokenStart = 0;
  let inString = false;
  const flush = (end: number): void => {
    let from = tokenStart;
    let to = end;
    while (from < to && text.charCodeAt(from) === 32) from++;
    while (to > from && text.charCodeAt(to - 1) === 32) to--;
    if (from >= to) return;
    const first = text.charCodeAt(from);
    const last = text.charCodeAt(to - 1);
    const plain = first > 32 && first < 127 && last > 32 && last < 127;
    const token = plain ? text.slice(from, to) : text.slice(from, to).trim();
    if (token !== '') stack[stack.length - 1]?.push(token);
  };
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (inString) {
      if (code === 39) {
        if (text.charCodeAt(at + 1) === 39) at++;
        else inString = false;
      }
      continue;
    }
    if (code === 39) inString = true;
    else if (code === 40) {
      const typeName = text.slice(tokenStart, at).trim();
      const list: StepValue[] = typeName === '' ? [] : [typeName];
      stack[stack.length - 1]?.push(list);
      if (stack.length > MAX_STEP_DEPTH) return null;
      stack.push(list);
      tokenStart = at + 1;
    } else if (code === 41) {
      flush(at);
      if (stack.length > 1) stack.pop();
      tokenStart = at + 1;
    } else if (code === 44) {
      flush(at);
      tokenStart = at + 1;
    }
  }
  flush(text.length);
  return root;
}

/** Every `#n` reference inside a value tree. */
export function stepReferences(values: readonly StepValue[]): number[] {
  const refs: number[] = [];
  const visit = (items: readonly StepValue[]): void => {
    for (const value of items) {
      if (Array.isArray(value)) visit(value);
      else if (value.charCodeAt(0) === 35) {
        const id = Number(value.slice(1));
        if (Number.isInteger(id)) refs.push(id);
      }
    }
  };
  visit(values);
  return refs;
}

/** The text of a STEP string value (quotes removed, '' and the `\X2\` escapes undone); '$', '*' and non-strings give ''. */
export function stepString(value: StepValue | undefined): string {
  if (typeof value !== 'string' || !value.startsWith("'")) return '';
  return unescapeStep(value.slice(1, -1).replace(/''/g, "'"));
}

/** Parses record bodies (`TYPE(args)`) into `entities`, then checks the references; shared by `readStep` and `stepFileOfRecords`. */
function addBodies(bodies: Iterable<readonly [number, string]>, entities: Map<number, StepEntity>, note: (message: string) => void): void {
  for (const [id, body] of bodies) {
    if (entities.size >= MAX_STEP_ENTITIES) {
      note(`more than ${MAX_STEP_ENTITIES} entities`);
      break;
    }
    const type = entityName(body);
    const open = body.indexOf('(');
    if (type === '(complex)' || open < 0 || !body.endsWith(')')) {
      note(`unparsable statement: #${id}=${body.slice(0, 60)}`);
      continue;
    }
    const args = argumentsOf(body.slice(open + 1, -1));
    if (args === null) {
      note(`#${id} ${type}: nesting deeper than ${MAX_STEP_DEPTH}`);
      continue;
    }
    entities.set(id, { id, type, args });
  }
  for (const entity of entities.values()) {
    for (const ref of stepReferences(entity.args)) if (!entities.has(ref)) note(`#${entity.id} ${entity.type} references missing #${ref}`);
  }
}

/** Reads a STEP physical file; a damaged record is reported in `errors` and skipped. */
export function readStep(text: string): StepFile {
  const errors: string[] = [];
  const entities = new Map<number, StepEntity>();
  const note = (message: string): void => {
    if (errors.length < MAX_STEP_ERRORS) errors.push(message);
  };
  if (text.length > MAX_STEP_TEXT) {
    note(`file larger than ${MAX_STEP_TEXT} characters`);
    return { schema: '', entities, errors };
  }
  const { header, bodies } = parseRecords(text);
  const schema = SCHEMA.exec(header)?.[1] ?? '';
  if (!text.startsWith('ISO-10303-21;')) note('missing ISO-10303-21 header');
  if (!text.trimEnd().endsWith('END-ISO-10303-21;')) note('missing END-ISO-10303-21 trailer');
  addBodies(bodies, entities, note);
  return { schema, entities, errors };
}

/** Index of the quote that closes the string opening at `open` (`''` is an escaped quote), -1 when the string never closes. */
function stringEnd(text: string, open: number): number {
  let close = text.indexOf("'", open + 1);
  while (close >= 0 && text.charCodeAt(close + 1) === 39) close = text.indexOf("'", close + 2);
  return close;
}

/** True for the characters that end an argument token in `argumentsOf`: `(`, `)` and `,`. */
const endsToken = (code: number): boolean => code === 40 || code === 41 || code === 44;

/** The value `stepReferences` reads from the token that starts with the `#` at `at` (NaN when it is not an integer), and the index after the token. */
function referenceToken(text: string, at: number): readonly [number, number] {
  let id = 0;
  let end = at + 1;
  for (let code = text.charCodeAt(end); code >= 48 && code <= 57; code = text.charCodeAt(++end)) id = id * 10 + (code - 48);
  if (end >= text.length || endsToken(text.charCodeAt(end))) return [id, end];
  while (end < text.length && !endsToken(text.charCodeAt(end))) end++;
  const value = Number(text.slice(at + 1, end));
  return [Number.isInteger(value) ? value : Number.NaN, end];
}

/** True when the `#` at `at` starts an argument token: only whitespace between it and the previous `(`, `)`, `,` or the start `from`. */
function startsToken(text: string, at: number, from: number): boolean {
  let before = at - 1;
  while (before >= from && text.charCodeAt(before) <= 32) before--;
  return before < from || endsToken(text.charCodeAt(before));
}

/**
 * Calls `onReference` for each `#n` of a record body, strings skipped, without building its value tree (jumps from `#` to `#` and over strings).
 * @invariant the references of `stepReferences(argumentsOf(body))`, in order: a token that starts with `#` and reads as an integer (`#` alone is 0)
 */
function scanReferences(text: string, onReference: (id: number) => void, from = 0): void {
  let at = text.indexOf('#', from);
  let quote = text.indexOf("'", from);
  while (at >= 0) {
    if (quote >= 0 && quote < at) {
      const close = stringEnd(text, quote);
      if (close < 0) return;
      if (at < close) at = text.indexOf('#', close + 1);
      quote = text.indexOf("'", close + 1);
      continue;
    }
    if (!startsToken(text, at, from)) {
      at = text.indexOf('#', at + 1);
      continue;
    }
    const [id, end] = referenceToken(text, at);
    if (!Number.isNaN(id)) onReference(id);
    at = text.indexOf('#', end);
  }
}

/** True when `argumentsOf` would refuse the body for nesting (depth over `MAX_STEP_DEPTH`, strings skipped); counts without building values. */
function tooDeep(text: string, from: number): boolean {
  let open = 0;
  for (let at = text.indexOf('(', from); at >= 0 && open <= MAX_STEP_DEPTH; at = text.indexOf('(', at + 1)) open++;
  if (open <= MAX_STEP_DEPTH) return false;
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code === 39) {
      const close = stringEnd(text, at);
      if (close < 0) return false;
      at = close;
    } else if (code === 40 && ++depth > MAX_STEP_DEPTH) return true;
    else if (code === 41 && depth > 0) depth--;
  }
  return false;
}

/** An entity of a writer's record whose arguments are parsed on first read (a body `tooDeep` refused never becomes one). */
class RecordEntity implements StepEntity {
  private parsed: StepValue[] | undefined = undefined;
  /** `record` is the whole `NAME(...)` text, `open` the index of its first parenthesis. */
  constructor(
    readonly id: number,
    readonly type: string,
    private readonly record: string,
    private readonly open: number,
  ) {}
  /** Calls `onReference` for each `#n` of the arguments. */
  references(onReference: (id: number) => void): void {
    scanReferences(this.record, onReference, this.open + 1);
  }
  get args(): StepValue[] {
    this.parsed ??= argumentsOf(this.record.slice(this.open + 1, -1)) ?? [];
    return this.parsed;
  }
}

/** The entity name of a writer record `NAME(...)` (`[A-Z0-9_]`, up to 128) read without a regex; other shapes go through `entityName`. */
function recordName(body: string, open: number): string {
  if (open < 1 || open > 128) return entityName(body);
  for (let at = 0; at < open; at++) {
    const code = body.charCodeAt(at);
    if (!((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95)) return entityName(body);
  }
  return body.slice(0, open);
}

/**
 * The file a writer's own record list stands for (`records[i]` is `#i+1`), without writing or scanning text: the same entities `readStep` reads from
 * the joined text, for a caller that needs no independent re-parse. Arguments are parsed on first read (a checker reads a few of them per entity);
 * records are checked first (shape, nesting), then each reference is checked against the records kept.
 */
export function stepFileOfRecords(schema: string, records: readonly string[]): StepFile {
  const errors: string[] = [];
  const entities = new Map<number, StepEntity>();
  const note = (message: string): void => {
    if (errors.length < MAX_STEP_ERRORS) errors.push(message);
  };
  const types = new Map<string, string>();
  let full = false;
  const kept: Array<RecordEntity | undefined> = records.map((body, index) => {
    const id = index + 1;
    if (full || entities.size >= MAX_STEP_ENTITIES) {
      if (!full) note(`more than ${MAX_STEP_ENTITIES} entities`);
      full = true;
      return undefined;
    }
    const open = body.indexOf('(');
    const type = recordName(body, open);
    if (type === '(complex)' || open < 0 || !body.endsWith(')')) {
      note(`unparsable statement: #${id}=${body.slice(0, 60)}`);
      return undefined;
    }
    if (tooDeep(body, open + 1)) {
      note(`#${id} ${type}: nesting deeper than ${MAX_STEP_DEPTH}`);
      return undefined;
    }
    const shared = types.get(type) ?? type;
    types.set(shared, shared);
    const entity = new RecordEntity(id, shared, body, open);
    entities.set(id, entity);
    return entity;
  });
  let from: RecordEntity | undefined;
  const check = (ref: number): void => {
    if (kept[ref - 1] === undefined && from !== undefined) note(`#${from.id} ${from.type} references missing #${ref}`);
  };
  for (from of kept) from?.references(check);
  return { schema, entities, errors };
}
