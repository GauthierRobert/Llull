/** `doc.systems.naming` (systems 03 SVC, TR-SVC-14, gap 12 S3P-REF-05): the grammars a project defines and the naming rule bound to each object class. Built-in grammars live in code. */

import type { CadDocument } from '@core/model/types';
import { own } from '../shared/own';
import { BUILTIN_GRAMMARS } from './builtin';
import type { NamingClass } from './bounds';
import type { TagGrammar, TagValues } from './grammar';

export interface NamingRule {
  readonly grammar: string;
  /** Fixed values of the non-counting fields (e.g. the system of every duct tag). */
  readonly values: TagValues;
}

export interface NamingSlice {
  readonly version: 1;
  readonly grammars: Readonly<Record<string, TagGrammar>>;
  readonly grammarOrder: readonly string[];
  readonly rules: Readonly<Partial<Record<NamingClass, NamingRule>>>;
}

export const EMPTY_NAMING: NamingSlice = { version: 1, grammars: {}, grammarOrder: [], rules: {} };

export const getNaming = (doc: Pick<CadDocument, 'systems'>): NamingSlice => doc.systems?.naming ?? EMPTY_NAMING;

export const withNaming = (doc: CadDocument, naming: NamingSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, naming } });

/** The grammar `id`: a built-in or a project one. */
export const grammarOf = (doc: Pick<CadDocument, 'systems'>, id: string): TagGrammar | undefined =>
  own(BUILTIN_GRAMMARS, id) ?? own(getNaming(doc).grammars, id);

/** Every grammar in order: built-ins first, then the project's in definition order. */
export const allGrammars = (doc: Pick<CadDocument, 'systems'>): TagGrammar[] => {
  const slice = getNaming(doc);
  return [...Object.values(BUILTIN_GRAMMARS), ...slice.grammarOrder.flatMap((id) => own(slice.grammars, id) ?? [])];
};
