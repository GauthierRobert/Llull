/**
 * Reference-segment patterns without a backtracking engine: a restricted regular syntax is parsed here and matched by a Thompson NFA state-set simulation, so matching a text takes
 * O(states x length) whatever the pattern (no exponential or high-degree backtracking, which JS RegExp has). Syntax: literals, escapes (`\d \w \s \D \W \S` and escaped punctuation),
 * `.`, character classes `[a-z_]` / `[^...]`, non-capturing groups `(?:...)`, alternation `|`, quantifiers `* + ? {n} {n,} {n,m}`. Refused: capture groups, back references,
 * lookarounds, anchors, flags. Matching is over UTF-16 code units, case sensitive.
 * @invariant pure; a pattern is compiled once (cached); the automaton has at most MAX_NFA_STATES states
 */

export const MAX_NFA_STATES = 4000;
const MAX_REPEAT = 1000;

type Pred = (code: number) => boolean;

type Node =
  | { readonly kind: 'char'; readonly test: Pred }
  | { readonly kind: 'seq'; readonly parts: readonly Node[] }
  | { readonly kind: 'alt'; readonly options: readonly Node[] }
  | { readonly kind: 'repeat'; readonly node: Node; readonly min: number; readonly max: number };

interface State {
  /** `char`: consume one code unit satisfying `test`; `split`: epsilon to `out` and `alt`; `eps`: epsilon to `out`; `match`. */
  readonly type: 'char' | 'split' | 'eps' | 'match';
  readonly test?: Pred;
  out: number;
  alt: number;
}

export interface CompiledPattern {
  readonly states: readonly State[];
  readonly start: number;
}

export type Compiled = { readonly ok: true; readonly pattern: CompiledPattern } | { readonly ok: false; readonly problem: string };

const WORD: Pred = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const DIGIT: Pred = (c) => c >= 48 && c <= 57;
const SPACE_CODES = new Set([32, 9, 10, 11, 12, 13, 160, 5760, 8232, 8233, 8239, 8287, 12288, 65279]);
const SPACE: Pred = (c) => SPACE_CODES.has(c) || (c >= 8192 && c <= 8202);
const ANY: Pred = (c) => c !== 10 && c !== 13 && c !== 8232 && c !== 8233;
const not =
  (test: Pred): Pred =>
  (c) =>
    !test(c);
const CLASS_ESCAPES: Readonly<Record<string, Pred>> = { d: DIGIT, w: WORD, s: SPACE, D: not(DIGIT), W: not(WORD), S: not(SPACE) };
const CONTROL: Readonly<Record<string, number>> = { t: 9, n: 10, r: 13, f: 12, v: 11, '0': 0 };

class Problem extends Error {}

class Parser {
  private index = 0;
  constructor(private readonly source: string) {}

  parse(): Node {
    const node = this.alternation();
    if (this.index < this.source.length) throw new Problem(`unexpected "${this.source[this.index]}" at ${this.index}`);
    return node;
  }

  private alternation(): Node {
    const options: Node[] = [this.sequence()];
    while (this.source[this.index] === '|') {
      this.index += 1;
      options.push(this.sequence());
    }
    return options.length === 1 ? (options[0] as Node) : { kind: 'alt', options };
  }

  private sequence(): Node {
    const parts: Node[] = [];
    while (this.index < this.source.length && this.source[this.index] !== '|' && this.source[this.index] !== ')')
      parts.push(this.quantified());
    return { kind: 'seq', parts };
  }

  private quantified(): Node {
    let node = this.atom();
    for (;;) {
      const ch = this.source[this.index];
      let min: number;
      let max: number;
      if (ch === '*') [min, max] = [0, Number.POSITIVE_INFINITY];
      else if (ch === '+') [min, max] = [1, Number.POSITIVE_INFINITY];
      else if (ch === '?') [min, max] = [0, 1];
      else if (ch === '{') {
        const match = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.source.slice(this.index));
        if (match === null) throw new Problem(`a "{" at ${this.index} is not a repeat {n}, {n,} or {n,m} (escape it as \\{)`);
        min = Number(match[1]);
        max = match[2] === undefined ? min : match[3] === '' ? Number.POSITIVE_INFINITY : Number(match[3]);
        if (min > max || min > MAX_REPEAT || (Number.isFinite(max) && max > MAX_REPEAT))
          throw new Problem(`repeat count at ${this.index} is above ${MAX_REPEAT} or min is above max`);
        this.index += match[0].length - 1;
      } else return node;
      this.index += 1;
      if (this.source[this.index] === '?') throw new Problem('lazy quantifiers are not supported');
      node = { kind: 'repeat', node, min, max };
    }
  }

  private atom(): Node {
    const ch = this.source[this.index] as string;
    if (ch === '(') {
      if (!this.source.startsWith('(?:', this.index))
        throw new Problem(`only non-capturing groups (?:...) are allowed (at ${this.index}: no capture groups, lookarounds or flags)`);
      this.index += 3;
      const inner = this.alternation();
      if (this.source[this.index] !== ')') throw new Problem('a group is not closed');
      this.index += 1;
      return inner;
    }
    if (ch === '[') return this.charClass();
    if (ch === '.') {
      this.index += 1;
      return { kind: 'char', test: ANY };
    }
    if (ch === '\\') return { kind: 'char', test: this.escape(false) };
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') throw new Problem(`nothing to repeat at ${this.index}`);
    if (ch === '^' || ch === '$') throw new Problem('anchors are not supported (a pattern always matches the whole segment)');
    if (ch === ')' || ch === '}' || ch === ']') throw new Problem(`unexpected "${ch}" at ${this.index} (escape it)`);
    this.index += 1;
    const code = ch.charCodeAt(0);
    return { kind: 'char', test: (c) => c === code };
  }

  /** One escape at `index` (a backslash): a class escape or one code unit. Inside a class `\b` is a backspace; outside it is refused. */
  private escape(inClass: boolean): Pred {
    const next = this.source[this.index + 1];
    if (next === undefined) throw new Problem('a pattern cannot end with a backslash');
    this.index += 2;
    const classEscape = CLASS_ESCAPES[next];
    if (classEscape !== undefined) return classEscape;
    if (/[1-9]/.test(next) || next === 'k' || next === 'K') throw new Problem('back references are not supported');
    if (next === 'b' && !inClass) throw new Problem('word boundaries are not supported');
    if (next === 'B' || next === 'p' || next === 'P' || next === 'u' || next === 'x' || next === 'c')
      throw new Problem(`\\${next} is not supported`);
    const code = next === 'b' ? 8 : (CONTROL[next] ?? next.charCodeAt(0));
    return (c) => c === code;
  }

  private charClass(): Node {
    this.index += 1;
    const negate = this.source[this.index] === '^';
    if (negate) this.index += 1;
    const tests: Pred[] = [];
    const ranges: Array<[number, number]> = [];
    let closed = false;
    while (this.index < this.source.length) {
      const ch = this.source[this.index] as string;
      if (ch === ']') {
        this.index += 1;
        closed = true;
        break;
      }
      const low = this.classChar(tests);
      if (
        low !== undefined &&
        this.source[this.index] === '-' &&
        this.source[this.index + 1] !== undefined &&
        this.source[this.index + 1] !== ']'
      ) {
        this.index += 1;
        const high = this.classChar(tests);
        if (high === undefined || high < low) throw new Problem('a range in a character class is out of order or ends in a class escape');
        ranges.push([low, high]);
      } else if (low !== undefined) ranges.push([low, low]);
    }
    if (!closed) throw new Problem('a character class is not closed');
    const inside: Pred = (c) => ranges.some(([a, b]) => c >= a && c <= b) || tests.some((test) => test(c));
    return { kind: 'char', test: negate ? not(inside) : inside };
  }

  /** The code unit of one class member; a class escape is pushed to `tests` and gives undefined. */
  private classChar(tests: Pred[]): number | undefined {
    if (this.source[this.index] === '\\') {
      const start = this.index;
      const test = this.escape(true);
      const next = this.source[start + 1] as string;
      if (CLASS_ESCAPES[next] !== undefined) {
        tests.push(test);
        return undefined;
      }
      return next === 'b' ? 8 : (CONTROL[next] ?? next.charCodeAt(0));
    }
    const code = (this.source[this.index] as string).charCodeAt(0);
    this.index += 1;
    return code;
  }
}

/** Builds the automaton states of `node` leading to `next`; returns the entry state. */
function build(node: Node, states: State[], next: number): number {
  if (states.length > MAX_NFA_STATES)
    throw new Problem(`the pattern needs more than ${MAX_NFA_STATES} automaton states (smaller repeat counts)`);
  const add = (state: State): number => states.push(state) - 1;
  switch (node.kind) {
    case 'char':
      return add({ type: 'char', test: node.test, out: next, alt: -1 });
    case 'seq': {
      let entry = next;
      for (let k = node.parts.length - 1; k >= 0; k -= 1) entry = build(node.parts[k] as Node, states, entry);
      return entry;
    }
    case 'alt': {
      const entries = node.options.map((option) => build(option, states, next));
      return entries.slice(1).reduce((left, right) => add({ type: 'split', out: left, alt: right }), entries[0] as number);
    }
    case 'repeat': {
      let entry = next;
      if (!Number.isFinite(node.max)) {
        const loop = add({ type: 'split', out: -1, alt: next });
        const body = build(node.node, states, loop);
        (states[loop] as State).out = body;
        entry = loop;
      } else
        for (let k = node.min; k < node.max; k += 1) {
          const body = build(node.node, states, entry);
          entry = add({ type: 'split', out: body, alt: next });
        }
      for (let k = 0; k < node.min; k += 1) entry = build(node.node, states, entry);
      return entry;
    }
  }
}

const cache = new Map<string, Compiled>();

/** The automaton of `source`, or why it is not a supported pattern. */
export function compilePattern(source: string): Compiled {
  const cached = cache.get(source);
  if (cached !== undefined) return cached;
  let result: Compiled;
  try {
    if (source.length > 512) throw new Problem('the pattern is longer than 512 characters');
    const ast = new Parser(source).parse();
    const states: State[] = [{ type: 'match', out: -1, alt: -1 }];
    const start = build(ast, states, 0);
    result = { ok: true, pattern: { states, start } };
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    result = { ok: false, problem: `"${source}": ${error.message}` };
  }
  if (cache.size > 256) cache.clear();
  cache.set(source, result);
  return result;
}

export interface MatchLengths {
  /** Lengths L >= 1 for which `text[from, from + L)` matches the whole pattern, longest first. */
  readonly lengths: number[];
  /** State visits made (at most states x (length + 1)): the cost bound the tests assert. */
  readonly steps: number;
}

/** Every length of text starting at `from` the pattern matches in full: one pass of the state-set simulation. */
export function matchLengths(pattern: CompiledPattern, text: string, from: number): MatchLengths {
  const { states } = pattern;
  const mark = new Int32Array(states.length).fill(-1);
  let steps = 0;
  const close = (set: number[], state: number, generation: number): void => {
    const stack = [state];
    while (stack.length > 0) {
      const current = stack.pop() as number;
      if (mark[current] === generation) continue;
      mark[current] = generation;
      steps += 1;
      const item = states[current] as State;
      if (item.type === 'split') stack.push(item.out, item.alt);
      else if (item.type === 'eps') stack.push(item.out);
      else set.push(current);
    }
  };
  let current: number[] = [];
  close(current, pattern.start, 0);
  const lengths: number[] = [];
  for (let at = from; ; at += 1) {
    if (current.some((state) => (states[state] as State).type === 'match') && at > from) lengths.push(at - from);
    if (at >= text.length || current.length === 0) break;
    const code = text.charCodeAt(at);
    const next: number[] = [];
    for (const state of current) {
      const item = states[state] as State;
      steps += 1;
      if (item.type === 'char' && (item.test as Pred)(code)) close(next, item.out, at - from + 1);
    }
    current = next;
  }
  return { lengths: lengths.reverse(), steps };
}

/** Whether the whole of `text` matches the pattern. */
export function fullMatch(pattern: CompiledPattern, text: string): boolean {
  return matchLengths(pattern, text, 0).lengths.includes(text.length) || (text.length === 0 && matchesEmpty(pattern));
}

function matchesEmpty(pattern: CompiledPattern): boolean {
  const { states } = pattern;
  const seen = new Set<number>();
  const stack = [pattern.start];
  while (stack.length > 0) {
    const state = stack.pop() as number;
    if (seen.has(state)) continue;
    seen.add(state);
    const item = states[state] as State;
    if (item.type === 'match') return true;
    if (item.type === 'split') stack.push(item.out, item.alt);
  }
  return false;
}
