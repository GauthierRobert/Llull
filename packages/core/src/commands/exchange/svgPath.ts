/** SVG path data (`d`) → normalised subpaths: M L H V C S Q T A Z, absolute and relative, implicit repeats. Pure, never throws. */

import type { Vec2 } from '../../model/types';

export type PathSegment =
  | { readonly type: 'line'; readonly to: Vec2 }
  | { readonly type: 'cubic'; readonly c1: Vec2; readonly c2: Vec2; readonly to: Vec2 }
  | {
      readonly type: 'arc';
      readonly rx: number;
      readonly ry: number;
      /** Degrees. */
      readonly rotation: number;
      readonly large: boolean;
      readonly sweep: boolean;
      readonly to: Vec2;
    };

export interface Subpath {
  readonly start: Vec2;
  readonly segments: PathSegment[];
  readonly closed: boolean;
}

export interface ParsedPath {
  readonly subpaths: Subpath[];
  /** Commands read (implicit repeats count each). */
  readonly commands: number;
  /** Set when the data stopped being valid: everything before the fault is kept (the SVG error rule). */
  readonly error: string | null;
}

/** Arguments per command letter. */
const ARITY: Readonly<Record<string, number>> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

const SEPARATOR = /[\s,]*/y;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

class Cursor {
  at = 0;
  constructor(readonly text: string) {}
  skip(): void {
    SEPARATOR.lastIndex = this.at;
    SEPARATOR.exec(this.text);
    this.at = SEPARATOR.lastIndex;
  }
  done(): boolean {
    this.skip();
    return this.at >= this.text.length;
  }
  number(): number | null {
    this.skip();
    NUMBER.lastIndex = this.at;
    const match = NUMBER.exec(this.text);
    if (match === null) return null;
    this.at = NUMBER.lastIndex;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
  }
  /** An arc flag: one `0` / `1` character, no separator needed after it. */
  flag(): boolean | null {
    this.skip();
    const char = this.text[this.at];
    if (char !== '0' && char !== '1') return null;
    this.at += 1;
    return char === '1';
  }
  letter(): string | null {
    this.skip();
    const char = this.text[this.at];
    if (char === undefined || !/[MmLlHhVvCcSsQqTtAaZz]/.test(char)) return null;
    this.at += 1;
    return char;
  }
}

type Args = readonly [number, number, number, number, number, number, number];

/** Reads the arguments of one command (padded with zeros to the longest arity, arc = 7); null when any is missing / malformed. */
function readArguments(cursor: Cursor, letter: string): Args | null {
  const values: number[] = [];
  for (let k = 0; k < (ARITY[letter.toLowerCase()] ?? 0); k++) {
    const value = letter.toLowerCase() === 'a' && (k === 3 || k === 4) ? cursor.flag() : cursor.number();
    if (value === null) return null;
    values.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
  }
  const at = (k: number): number => values[k] ?? 0;
  return [at(0), at(1), at(2), at(3), at(4), at(5), at(6)];
}

const reflect = (about: Vec2, point: Vec2): Vec2 => [2 * about[0] - point[0], 2 * about[1] - point[1]];
const quadToCubic = (from: Vec2, control: Vec2, to: Vec2): PathSegment => ({
  type: 'cubic',
  c1: [from[0] + (2 / 3) * (control[0] - from[0]), from[1] + (2 / 3) * (control[1] - from[1])],
  c2: [to[0] + (2 / 3) * (control[0] - to[0]), to[1] + (2 / 3) * (control[1] - to[1])],
  to,
});

interface PenState {
  current: Vec2;
  start: Vec2;
  /** Last cubic second control (after C / S) or quadratic control (after Q / T), for the smooth commands. */
  cubicControl: Vec2 | null;
  quadControl: Vec2 | null;
}

/** The segment of one command with its arguments (M handled by the caller); also advances the pen. */
function segmentOf(pen: PenState, letter: string, n: Args): PathSegment | null {
  const relative = letter === letter.toLowerCase();
  const [ox, oy] = relative ? pen.current : [0, 0];
  const at = (x: number, y: number): Vec2 => [ox + x, oy + y];
  const { current } = pen;
  let segment: PathSegment | null = null;
  let cubicControl: Vec2 | null = null;
  let quadControl: Vec2 | null = null;
  switch (letter.toLowerCase()) {
    case 'l':
      segment = { type: 'line', to: at(n[0], n[1]) };
      break;
    case 'h':
      segment = { type: 'line', to: [relative ? current[0] + n[0] : n[0], current[1]] };
      break;
    case 'v':
      segment = { type: 'line', to: [current[0], relative ? current[1] + n[0] : n[0]] };
      break;
    case 'c':
      segment = { type: 'cubic', c1: at(n[0], n[1]), c2: at(n[2], n[3]), to: at(n[4], n[5]) };
      cubicControl = segment.c2;
      break;
    case 's':
      segment = {
        type: 'cubic',
        c1: pen.cubicControl === null ? current : reflect(current, pen.cubicControl),
        c2: at(n[0], n[1]),
        to: at(n[2], n[3]),
      };
      cubicControl = segment.c2;
      break;
    case 'q':
      quadControl = at(n[0], n[1]);
      segment = quadToCubic(current, quadControl, at(n[2], n[3]));
      break;
    case 't':
      quadControl = pen.quadControl === null ? current : reflect(current, pen.quadControl);
      segment = quadToCubic(current, quadControl, at(n[0], n[1]));
      break;
    case 'a':
      segment = { type: 'arc', rx: n[0], ry: n[1], rotation: n[2], large: n[3] === 1, sweep: n[4] === 1, to: at(n[5], n[6]) };
      break;
  }
  pen.cubicControl = cubicControl;
  pen.quadControl = quadControl;
  if (segment !== null) pen.current = segment.to;
  return segment;
}

/**
 * Parses path data. Stops at the first malformed command and keeps the subpaths before it (`error` says where).
 * @failure more than `maxCommands` commands -> `commands` exceeds the limit and parsing stops (the caller refuses)
 */
export function parsePathData(data: string, maxCommands: number): ParsedPath {
  const cursor = new Cursor(data);
  const subpaths: Subpath[] = [];
  const pen: PenState = { current: [0, 0], start: [0, 0], cubicControl: null, quadControl: null };
  const held: { open: { start: Vec2; segments: PathSegment[] } | null } = { open: null };
  let commands = 0;
  let error: string | null = null;
  const flush = (closed: boolean): void => {
    if (held.open !== null) subpaths.push({ start: held.open.start, segments: held.open.segments, closed });
    held.open = null;
  };
  let letter: string | null = null;
  while (error === null && !cursor.done() && commands <= maxCommands) {
    const next = cursor.letter();
    if (next !== null) letter = next;
    else if (letter === null) error = `unexpected character at ${cursor.at}`;
    if (letter === null || error !== null) break;
    if (next !== null && commands === 0 && letter.toLowerCase() !== 'm') {
      error = 'path data must start with a moveto';
      break;
    }
    commands += 1;
    if (letter.toLowerCase() === 'z') {
      const closing = held.open;
      if (closing !== null) {
        const last = closing.segments[closing.segments.length - 1]?.to ?? closing.start;
        if (last[0] !== closing.start[0] || last[1] !== closing.start[1]) closing.segments.push({ type: 'line', to: closing.start });
      }
      flush(closing !== null);
      pen.current = pen.start;
      pen.cubicControl = null;
      pen.quadControl = null;
      letter = null;
      continue;
    }
    const values = readArguments(cursor, letter);
    if (values === null) {
      error = `bad arguments for '${letter}' at ${cursor.at}`;
      break;
    }
    if (letter.toLowerCase() === 'm') {
      flush(false);
      const to: Vec2 = letter === 'm' ? [pen.current[0] + values[0], pen.current[1] + values[1]] : [values[0], values[1]];
      pen.current = to;
      pen.start = to;
      pen.cubicControl = null;
      pen.quadControl = null;
      held.open = { start: to, segments: [] };
      letter = letter === 'm' ? 'l' : 'L';
      continue;
    }
    held.open ??= { start: pen.current, segments: [] };
    const segment = segmentOf(pen, letter, values);
    if (segment !== null) held.open.segments.push(segment);
  }
  flush(false);
  return { subpaths: subpaths.filter((sub) => sub.segments.length > 0), commands, error };
}
