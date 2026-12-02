/** Bounds shared by the `define_tag_grammar` parameters and the load-time slice schema (one source: a file the command accepts is a file that loads). */

export const MAX_GRAMMARS = 200;
export const MAX_SEGMENTS = 24;
export const MAX_ENUM_VALUES = 200;
export const MAX_SEGMENT_TEXT = 64;
export const MAX_SEPARATOR = 4;
export const MAX_NUMBER_WIDTH = 12;
export const MAX_TAG_LENGTH = 256;
export const MAX_RULE_VALUES = 24;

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

/** A regular expression source usable as a reference segment pattern: valid and without capture groups. */
export function patternProblem(pattern: string): string | null {
  try {
    new RegExp(`^(?:${pattern})$`);
  } catch {
    return `"${pattern}" is not a regular expression`;
  }
  const groups = new RegExp(`${pattern}|`).exec('');
  if (groups !== null && groups.length > 1) return `"${pattern}" must not contain capture groups (write (?:...))`;
  return null;
}
