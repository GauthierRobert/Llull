/** Stable refusal codes of the naming commands (TR-SVC-14) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  NAM_GRAMMAR_INVALID:
    'Give 1..24 segments with unique field names (letters, digits, _), at least one non-literal segment, at most one sequence segment, enum values without repeats and reference patterns without capture groups.',
  NAM_BUILTIN_LOCKED:
    'Built-in grammars (iso81346, kks, lineNumber, room, cable, support, duct, tray, drawing) cannot be redefined: choose another id, or bind the built-in with { class, builtin }.',
  NAM_GRAMMAR_UNKNOWN:
    'Pass the id of a built-in grammar or one made by define_tag_grammar (parse_tag without grammar lists them in data.grammars).',
  NAM_CLASS_UNKNOWN: 'Use one of the object classes equipment, line, support, trapeze, space, duct, tray, cable, drawing, room, member.',
  NAM_VALUES_INVALID:
    'Give values for the fields of the grammar only, each fitting its segment (an enum member, a number within its bounds, a text matching the pattern).',
  NAM_RULE_INCOMPLETE:
    'The rule needs a value for every non-counting field: pass them in values when you bind it, or give them where the name is made.',
  NAM_OBJECT_UNKNOWN:
    'Name existing objects: equipment tag or id, tray / member element id or mark, routed line id or line number, space id or name, support id or mark.',
  NAM_TAG_COLLISION:
    'Two objects of one kind would get the same tag, or the tag is held by another object: choose other tags (collisions lists every pair); onCollision "skip" renames the rest.',
  NAM_TAG_INVALID: 'A tag is not empty, has no whitespace and no ":" (equipment ports are <tag>:<mark>).',
  NAM_RENAME_FAILED: 'The owning command refused the rename (see the summary); fix that and retry.',
  NAM_NOTHING_TO_DO: 'Give renames [{ object, tag }] or objects + grammar.',
  NAM_TAG_MISMATCH: 'The tag does not fit the grammar (position and expected text are in data).',
};

export const refuseNaming = tableRejection(REMEDIATION);
