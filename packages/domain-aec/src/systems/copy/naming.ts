/** Tags of the copies: the explicit `tagMap` first, then the naming rule of the object class, then the area's own default. Never a tag already in use (the document, this run). */

import type { CadDocument } from '@core/model/types';
import type { NamingClass } from '../naming/bounds';
import { proposeTag } from '../naming/rules';
import { own } from '../shared/own';
import type { CopySession } from './registry';

/** `old` with its trailing number counted up, or `old-2` ...: the first text that `taken` does not hold. */
export function bumpTag(old: string, taken: (tag: string) => boolean): string {
  const match = /^(.*?)(\d+)$/.exec(old);
  if (match === null) {
    for (let n = 2; ; n += 1) if (!taken(`${old}-${n}`)) return `${old}-${n}`;
  }
  const [, prefix = '', digits = ''] = match;
  for (let n = Number(digits) + 1; ; n += 1) {
    const candidate = `${prefix}${String(n).padStart(digits.length, '0')}`;
    if (!taken(candidate)) return candidate;
  }
}

export interface TagChoice {
  readonly tag: string;
  /** Why the tag is not the one asked for (a naming rule that could not be applied, a tagMap value in use), for the summary. */
  readonly note?: string;
}

/**
 * The tag of the copy of an object tagged `old` of naming class `objectClass`. `inUse` tells the tags of the area that exist now; `fallback` is the area default (given the
 * taken test). A `tagMap` value that is already in use is refused by returning `{ problem }`.
 */
export function chooseTag(
  session: CopySession,
  objectClass: NamingClass,
  old: string,
  given: Readonly<Record<string, string | number>>,
  inUse: (tag: string) => boolean,
  fallback: (taken: (tag: string) => boolean) => string,
): TagChoice | { readonly problem: string } {
  const taken = (tag: string): boolean => inUse(tag) || session.usedTags.has(tag);
  const mapped = own(session.request.tagMap, old);
  if (mapped !== undefined)
    return taken(mapped) ? { problem: `tagMap gives ${old} -> ${mapped}, a tag that is already in use` } : { tag: mapped };
  if (session.request.keepTags === true && !taken(old)) return { tag: old };
  const proposal = proposeTag(session.doc as CadDocument, objectClass, given, [...session.usedTags]);
  if (proposal?.ok === true && !taken(proposal.tag)) return { tag: proposal.tag };
  const tag = fallback(taken);
  return proposal?.ok === false ? { tag, note: `${proposal.reason} (default tag used)` } : { tag };
}
