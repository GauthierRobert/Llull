/**
 * `.lld` source -> statements. Pure text work: no registry, no document. Values stay unparsed nodes; their meaning comes from the target
 * param's schema later (schemaValue.ts).
 * @failure malformed line, misplaced header, unclosed block -> DESIGN_SYNTAX with its line
 */

import { DesignError } from './errors';
import { isComma, isSpace, sourceLines, splitTop, type SourceLine } from './lexer';
import { normalizeModulePath } from './modulePath';
import { KEYWORDS } from './valueExpr';

export type ValueNode =
  | { readonly kind: 'list'; readonly items: readonly ValueNode[] }
  | { readonly kind: 'string'; readonly value: string }
  /** `{…}` object or `[for …]` comprehension: a value expression (valueExpr.ts), evaluated against the param schema. */
  | { readonly kind: 'expr'; readonly text: string }
  | { readonly kind: 'word'; readonly text: string };

export interface Pair {
  /** Dotted key path: `hole.kind` -> ['hole', 'kind']. */
  readonly key: readonly string[];
  readonly value: ValueNode;
}

export type CheckOp = '==' | '~=' | '<=' | '>=' | '<' | '>';

interface Tolerance {
  readonly value: number;
  /** '%' (relative), a length unit, or null (document units). */
  readonly unit: string | null;
}

export type ModuleParamType = 'length' | 'number' | 'int';

export type Statement =
  | { readonly kind: 'header'; readonly line: number; readonly name: string; readonly pairs: readonly Pair[] }
  | { readonly kind: 'param'; readonly line: number; readonly name: string; readonly expression: string }
  | {
      readonly kind: 'fn';
      readonly line: number;
      readonly name: string;
      readonly params: readonly { readonly name: string; readonly fallback: string | null }[];
      readonly body: string;
    }
  | {
      readonly kind: 'command';
      readonly line: number;
      readonly command: string;
      /** Alias pattern (may hold `{expr}` placeholders), or null. */
      readonly alias: string | null;
      readonly pairs: readonly Pair[];
    }
  | {
      readonly kind: 'check';
      readonly line: number;
      readonly metric: string;
      readonly pairs: readonly Pair[];
      readonly op: CheckOp;
      readonly expected: ValueNode;
      readonly tolerance: Tolerance | null;
    }
  | {
      readonly kind: 'module';
      readonly line: number;
      readonly name: string;
      readonly params: readonly { readonly name: string; readonly type: ModuleParamType; readonly fallback: string | null }[];
      readonly body: readonly Statement[];
    }
  | {
      readonly kind: 'use';
      readonly line: number;
      /** Normalized module file path (relative to the root design folder). */
      readonly path: string;
      /** Namespace (may hold `{expr}` placeholders). */
      readonly ns: string;
      readonly pairs: readonly Pair[];
    }
  | { readonly kind: 'export'; readonly line: number; readonly names: readonly string[] }
  | {
      readonly kind: 'for';
      readonly line: number;
      readonly variable: string;
      readonly from: string;
      readonly to: string;
      readonly body: readonly Statement[];
    };

/** Words that start a statement and can never be a command name (contract-tested against the registry). */
export const RESERVED_WORDS: readonly string[] = ['design', 'param', 'check', 'expect', 'for', 'in', 'fn', 'module', 'use', 'export'];

const IDENTIFIER = /^[A-Za-z_]\w*$/;
const ALIAS = /^[A-Za-z_][\w{}+\-*/]*$/;
const NAMESPACE = /^[A-Za-z_][\w{}]*$/;
const CHECK_OPS: readonly CheckOp[] = ['==', '~=', '<=', '>=', '<', '>'];

/** Nesting limit of `for` blocks and `[…]` lists: deeper input is refused instead of overflowing the call stack. */
const MAX_NESTING = 64;

interface Cursor {
  index: number;
  depth: number;
  /** True while parsing a module body: `fn` and `export` are allowed in it, `param`, `check`, `design` and `module` are not. */
  inModule: boolean;
}

/** @failure a reserved word of the value grammar used as a name -> DESIGN_SYNTAX */
function declared(name: string, line: number): string {
  if (KEYWORDS.includes(name)) throw syntax(line, `"${name}" is a reserved word — rename it`, `Reserved: ${KEYWORDS.join(' ')}.`);
  return name;
}

const syntax = (line: number, detail: string, fix: string): DesignError => new DesignError('DESIGN_SYNTAX', line, detail, fix);

/** The statements of `source`. */
export function parseDesign(source: string): Statement[] {
  const lines = sourceLines(source);
  const cursor: Cursor = { index: 0, depth: 0, inModule: false };
  const statements = parseBlock(lines, cursor, null);
  const headerAt = statements.findIndex((s) => s.kind === 'header');
  if (headerAt > 0) {
    const header = statements[headerAt];
    throw syntax(header?.line ?? 0, '"design" header must be the first statement', 'Move the design line to the top.');
  }
  return statements;
}

function parseBlock(lines: readonly SourceLine[], cursor: Cursor, openedAt: number | null): Statement[] {
  if (cursor.depth >= MAX_NESTING) throw syntax(openedAt ?? 0, `blocks nested deeper than ${MAX_NESTING}`, 'Flatten the nested loops.');
  cursor.depth++;
  const statements: Statement[] = [];
  while (cursor.index < lines.length) {
    const current = lines[cursor.index];
    cursor.index++;
    if (current === undefined) break;
    if (current.text === '}') {
      if (openedAt === null) throw syntax(current.line, 'unexpected "}"', 'Remove it, or open a block with "for … {".');
      cursor.depth--;
      return statements;
    }
    statements.push(parseStatement(current, lines, cursor));
  }
  if (openedAt !== null) throw syntax(openedAt, 'block opened here is never closed', 'Add a line with "}".');
  return statements;
}

function parseStatement(source: SourceLine, lines: readonly SourceLine[], cursor: Cursor): Statement {
  const { line, text } = source;
  const first = /^\S+/.exec(text)?.[0] ?? '';
  if (cursor.inModule && ['param', 'check', 'design', 'module'].includes(first))
    throw syntax(
      line,
      `"${first}" is not allowed inside a module`,
      'A module has typed params in its header; check its exports from the top design.',
    );
  if (first === 'param') return parseParam(line, text);
  if (first === 'check') return parseCheck(line, text);
  if (first === 'fn') return parseFn(line, text, cursor.depth - (cursor.inModule ? 1 : 0));
  if (first === 'module') return parseModule(line, text, lines, cursor);
  if (first === 'use') return parseUse(line, text);
  if (first === 'export') return parseExport(line, text, cursor);
  if (first === 'for') {
    const m = /^for\s+([A-Za-z_]\w*)\s+in\s+(.+?)\s*\.\.\s*(.+?)\s*\{$/.exec(text);
    if (!m?.[1] || !m[2] || !m[3]) throw syntax(line, `malformed loop "${text}"`, 'Write: for i in 0..n-1 {');
    return { kind: 'for', line, variable: declared(m[1], line), from: m[2], to: m[3], body: parseBlock(lines, cursor, line) };
  }
  const tokens = splitTop(text, isSpace, line);
  if (first === 'design') {
    const name = tokens[1];
    if (name === undefined || !IDENTIFIER.test(name)) throw syntax(line, 'the design needs a name', 'Write: design bracket');
    return { kind: 'header', line, name, pairs: tokens.slice(2).map((t) => parsePair(t, line)) };
  }
  return parseCommand(line, tokens);
}

function parseModule(line: number, text: string, lines: readonly SourceLine[], cursor: Cursor): Statement {
  const head = /^module\s+([A-Za-z_]\w*)\s*\((.*)\)\s*\{$/.exec(text);
  if (!head?.[1]) throw syntax(line, `malformed module "${text}"`, 'Write: module fan(tipR: length = 867.5, blades: int = 36) {');
  if (cursor.depth !== 1) throw syntax(line, 'a module is only allowed at the top level of its file', 'Move it out of the block.');
  const seen = new Set<string>();
  const params = splitTop(head[2] ?? '', isComma, line).map((piece) => {
    const m = /^([A-Za-z_]\w*)\s*:\s*(length|number|int)\s*(?:=\s*(.+))?$/.exec(piece);
    if (!m?.[1] || !m[2])
      throw syntax(line, `"${piece}" is not a module parameter`, 'Write: name: length = 10 (types: length, number, int).');
    if (seen.has(m[1])) throw syntax(line, `module parameter ${m[1]} is declared twice`, 'Give each parameter its own name.');
    seen.add(m[1]);
    return { name: m[1], type: m[2] as ModuleParamType, fallback: m[3]?.trim() ?? null };
  });
  cursor.inModule = true;
  const body = parseBlock(lines, cursor, line);
  cursor.inModule = false;
  return { kind: 'module', line, name: head[1], params, body };
}

function parseUse(line: number, text: string): Statement {
  const tokens = splitTop(text, isSpace, line);
  const path = tokens[1];
  const ns = tokens[3];
  const form = 'Write: use "fan.lld" as fan with tipR=867.5 blades=36';
  if (path === undefined || !path.startsWith('"') || tokens[2] !== 'as' || ns === undefined)
    throw syntax(line, `malformed use "${text}"`, form);
  if (!NAMESPACE.test(ns))
    throw syntax(line, `"${ns}" is not a valid module namespace`, 'Use letters, digits and _ (and {expr} placeholders).');
  if (tokens[4] !== undefined && tokens[4] !== 'with') throw syntax(line, `unexpected "${tokens[4]}" in use`, form);
  const file = parseValue(path, line);
  if (file.kind !== 'string') throw syntax(line, `malformed use "${text}"`, form);
  return { kind: 'use', line, path: normalizeModulePath(file.value, line), ns, pairs: tokens.slice(5).map((t) => parsePair(t, line)) };
}

function parseExport(line: number, text: string, cursor: Cursor): Statement {
  if (!cursor.inModule || cursor.depth !== 2)
    throw syntax(line, 'export is only allowed directly inside a module', 'Put it at the end of the module body.');
  const names = splitTop(text.slice('export'.length), isComma, line);
  if (names.length === 0 || !names.every((n) => /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(n)))
    throw syntax(line, `malformed export "${text}"`, 'Write: export disk, blades');
  return { kind: 'export', line, names };
}

function parseFn(line: number, text: string, depth: number): Statement {
  if (depth > 1) throw syntax(line, 'fn is only allowed at the top level', 'Move the function out of the loop.');
  const head = /^fn\s+([A-Za-z_]\w*)\s*\(/.exec(text);
  let close = -1;
  for (let i = head?.[0].length ?? 0, open = 1; head !== null && i < text.length && close < 0; i++) {
    if (text[i] === '(') open++;
    else if (text[i] === ')' && --open === 0) close = i;
  }
  const equals = /^\s*=\s*(.+)$/.exec(close < 0 ? '' : text.slice(close + 1));
  if (head?.[1] === undefined || equals?.[1] === undefined)
    throw syntax(line, `malformed function "${text}"`, 'Write: fn tip(x, k = 2) = x * k');
  const params = splitTop(text.slice(head[0].length, close), isComma, line).map((piece) => {
    const parts = /^([A-Za-z_]\w*)\s*(?:=\s*(.+))?$/.exec(piece);
    if (!parts?.[1]) throw syntax(line, `"${piece}" is not a parameter`, 'Write a name, optionally with a default: b = 2');
    return { name: declared(parts[1], line), fallback: parts[2]?.trim() ?? null };
  });
  const seen = new Set<string>();
  for (const param of params) {
    if (seen.has(param.name)) throw syntax(line, `parameter ${param.name} is declared twice`, 'Give each parameter its own name.');
    seen.add(param.name);
  }
  return { kind: 'fn', line, name: head[1], params, body: equals[1].trim() };
}

function parseParam(line: number, text: string): Statement {
  const m = /^param\s+(\S+)\s*=\s*(.+)$/.exec(text);
  if (!m?.[1] || !m[2]) throw syntax(line, `malformed param "${text}"`, 'Write: param width = 80mm');
  if (!IDENTIFIER.test(m[1])) throw syntax(line, `"${m[1]}" is not a valid parameter name`, 'Use letters, digits and _ (not first).');
  return { kind: 'param', line, name: declared(m[1], line), expression: m[2].trim() };
}

function parseCommand(line: number, tokens: readonly string[]): Statement {
  const command = tokens[0] ?? '';
  if (!IDENTIFIER.test(command)) throw syntax(line, `"${command}" is not a command name`, 'Start the line with a command name.');
  const second = tokens[1];
  const hasAlias = second !== undefined && !second.includes('=');
  if (hasAlias && second !== '_' && !ALIAS.test(second))
    throw syntax(line, `"${second}" is not a valid alias`, 'Use letters, digits, _ and {expr} placeholders.');
  const alias = hasAlias && second !== '_' ? declared(second, line) : null;
  if (tokens.includes('expect'))
    throw syntax(line, `"expect" in a command line`, `A query is a check: check ${command} <params> path=<data path> expect == <value>`);
  return { kind: 'command', line, command, alias, pairs: tokens.slice(hasAlias ? 2 : 1).map((t) => parsePair(t, line)) };
}

function parseCheck(line: number, text: string): Statement {
  const tokens = splitTop(text.replace(/±/g, ' ± '), isSpace, line);
  const expectAt = tokens.indexOf('expect');
  const metric = tokens[1];
  if (metric === undefined || expectAt < 2) throw syntax(line, 'malformed check', 'Write: check volume of=part expect ~= 1200 ± 1%');
  const op = tokens[expectAt + 1] as CheckOp | undefined;
  if (op === undefined || !CHECK_OPS.includes(op))
    throw syntax(line, `unknown comparison "${op ?? ''}"`, `Use one of ${CHECK_OPS.join(' ')}.`);
  const rest = tokens.slice(expectAt + 2);
  const tolAt = rest.findIndex((t) => t === '±' || t === '+-' || t.startsWith('±') || t.startsWith('+-'));
  const valueTokens = tolAt < 0 ? rest : rest.slice(0, tolAt);
  if (valueTokens.length === 0) throw syntax(line, 'check has no expected value', 'Write the value after the comparison.');
  const tolText =
    tolAt < 0
      ? ''
      : rest
          .slice(tolAt)
          .join('')
          .replace(/^(±|\+-)/, '');
  return {
    kind: 'check',
    line,
    metric,
    pairs: tokens.slice(2, expectAt).map((t) => parsePair(t, line)),
    op,
    expected: parseValue(valueTokens.join(' '), line),
    tolerance: tolAt < 0 ? null : parseTolerance(tolText, line),
  };
}

function parseTolerance(text: string, line: number): Tolerance {
  const m = /^(\d+(?:\.\d+)?(?:e-?\d+)?)\s*(%|[a-z]+)?$/.exec(text);
  if (!m?.[1]) throw syntax(line, `malformed tolerance "${text}"`, 'Write: ± 0.1mm or ± 2%');
  return { value: Number(m[1]), unit: m[2] ?? null };
}

function parsePair(token: string, line: number): Pair {
  const eq = token.indexOf('=');
  if (eq <= 0) throw syntax(line, `expected key=value, got "${token}"`, 'Write params as key=value.');
  const key = token.slice(0, eq).split('.');
  if (!key.every((k) => IDENTIFIER.test(k))) throw syntax(line, `"${token.slice(0, eq)}" is not a valid key`, 'Use name or name.sub.');
  return { key, value: parseValue(token.slice(eq + 1), line) };
}

/** One value token: `[…]` list (`[for …]` / an `each` item: an expression), `"…"` string, `{…}` JSON, anything else a word (number, expression, name, anchor, boolean). */
export function parseValue(text: string, line: number, depth = 0): ValueNode {
  if (depth > MAX_NESTING) throw syntax(line, `lists nested deeper than ${MAX_NESTING}`, 'Flatten the list.');
  if (text === '') throw syntax(line, 'missing value', 'Write a value after "=".');
  if (/^\[\s*for\s/.test(text) || text.startsWith('{')) return { kind: 'expr', text };
  if (text.startsWith('[')) {
    if (!text.endsWith(']')) throw syntax(line, `malformed list "${text}"`, 'Close the list with "]".');
    const items = splitTop(text.slice(1, -1), isComma, line);
    if (items.some((item) => /^each\b/.test(item))) return { kind: 'expr', text };
    return { kind: 'list', items: items.map((item) => parseValue(item, line, depth + 1)) };
  }
  if (text.startsWith('"')) {
    try {
      return { kind: 'string', value: JSON.parse(text) as string };
    } catch {
      throw syntax(line, `malformed string ${text}`, 'Use JSON syntax inside quotes.');
    }
  }
  return { kind: 'word', text };
}
