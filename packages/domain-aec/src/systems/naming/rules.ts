/** Naming rules at work: the tag a new or copied object of an object class gets from the rule bound to the class (the next free number of the counting field). */

import type { CadDocument } from '@core/model/types';
import type { NamingClass } from './bounds';
import { nextTag, type TagValues } from './grammar';
import { getNaming, grammarOf } from './model';
import { tagsOfClass } from './targets';

export type Proposal = { readonly ok: true; readonly tag: string } | { readonly ok: false; readonly reason: string };

/**
 * The tag for a new object of `objectClass`: undefined when no rule is bound. `given` = values the creating command knows (they win over the rule's fixed values),
 * `taken` = tags that are free to count but not yet in the document (the other objects of the same batch).
 */
export function proposeTag(
  doc: CadDocument,
  objectClass: NamingClass,
  given: TagValues = {},
  taken: readonly string[] = [],
): Proposal | undefined {
  const rule = getNaming(doc).rules[objectClass];
  if (rule === undefined) return undefined;
  const grammar = grammarOf(doc, rule.grammar);
  if (grammar === undefined) return { ok: false, reason: `the rule of ${objectClass} names the missing grammar ${rule.grammar}` };
  const proposed = nextTag(grammar, { ...rule.values, ...given }, [...tagsOfClass(doc, objectClass), ...taken]);
  return 'tag' in proposed
    ? { ok: true, tag: proposed.tag }
    : { ok: false, reason: `naming rule ${rule.grammar} for ${objectClass}: ${proposed.problem}` };
}
