/** Bounds shared by the `define_tag_grammar` parameters and the load-time slice schema (one source: a file the command accepts is a file that loads). */

export const MAX_GRAMMARS = 200;
export const MAX_SEGMENTS = 24;
export const MAX_ENUM_VALUES = 200;
export const MAX_SEGMENT_TEXT = 64;
export const MAX_SEPARATOR = 4;
export const MAX_NUMBER_WIDTH = 12;
export const MAX_TAG_LENGTH = 256;
export const MAX_RULE_VALUES = 24;
export const MAX_UNBOUNDED_REPEATS = 2;

export const GRAMMAR_ID = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
export const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/** Object classes a naming rule can be bound to (the classes the creation and copy commands of the systems plugins name). */
export const NAMING_CLASSES = [
  'equipment',
  'line',
  'support',
  'trapeze',
  'space',
  'duct',
  'tray',
  'cable',
  'drawing',
  'room',
  'member',
] as const;
export type NamingClass = (typeof NAMING_CLASSES)[number];

/**
 * A regular expression source usable as a reference segment pattern: it must be valid and simple enough that matching it can never take exponential time. Allowed: literals,
 * escapes of classes / punctuation (`\d \w \s \. ...`), character classes, `.`, quantifiers `* + ? {n,m}`, and non-capturing groups `(?:...)`. Refused: capture groups, alternation
 * inside a group that is quantified, a quantified group that contains a quantifier (nested quantifiers), back references and lookarounds.
 */
export function patternProblem(pattern: string): string | null {
  try {
    new RegExp(`^(?:${pattern})$`);
  } catch {
    return `"${pattern}" is not a regular expression`;
  }
  if (/\\[1-9kK]/.test(pattern.replace(/\\\\/g, ''))) return `"${pattern}" must not use back references`;
  if (/\(\?[=!<]/.test(pattern)) return `"${pattern}" must not use lookarounds`;
  const groups = new RegExp(`${pattern}|`).exec('');
  if (groups !== null && groups.length > 1) return `"${pattern}" must not contain capture groups (write (?:...))`;
  // scan: each group records whether it holds a quantifier or an alternation; a quantified group may hold neither
  const stack: Array<{ quantified: boolean; alternation: boolean }> = [];
  let inClass = false;
  let unbounded = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const ch = pattern[index] as string;
    if (ch === '\\') {
      index += 1;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === '(') stack.push({ quantified: false, alternation: false });
    else if (ch === '|') {
      const top = stack.at(-1);
      if (top !== undefined) top.alternation = true;
    } else if (ch === ')') {
      const group = stack.pop();
      const next = pattern[index + 1];
      const quantifies = next === '*' || next === '+' || next === '{';
      if (group !== undefined && quantifies && (group.quantified || group.alternation))
        return `"${pattern}" repeats a group that contains a repeat or an alternative (nested quantifiers match in exponential time)`;
      const outer = stack.at(-1);
      if (outer !== undefined && (group?.quantified === true || quantifies)) outer.quantified = true;
      if (outer !== undefined && group?.alternation === true) outer.alternation = true;
    } else if (ch === '*' || ch === '+' || ch === '{') {
      if (ch !== '{' || /^\{\d+,\}/.test(pattern.slice(index))) unbounded += 1;
      const top = stack.at(-1);
      if (top !== undefined) top.quantified = true;
    }
  }
  // adjacent overlapping repeats (`[a-z]*[a-z]*[a-z]*...`) backtrack in polynomial time of a high degree: a pattern repeats without bound at most twice
  return unbounded > MAX_UNBOUNDED_REPEATS
    ? `"${pattern}" repeats without a bound more than ${MAX_UNBOUNDED_REPEATS} times (overlapping repeats match in polynomial time of a high degree)`
    : null;
}
