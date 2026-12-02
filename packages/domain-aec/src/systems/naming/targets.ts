/**
 * Registry of the objects that carry a tag a naming rule can write: each area registers its kind (`registerTagTarget` from its plugin's `onInstall`), so `retag_objects` and
 * the naming rules never switch on kinds. A target lists the tags in use (the counting of the next number reads them), finds an object by id or tag and writes a batch of renames.
 */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { NamingClass } from './bounds';

export interface TaggedObject {
  readonly id: string;
  readonly tag: string;
}

export interface TagTarget {
  /** Unique kind name (`equipment`, `line`, `space`, ...). */
  readonly kind: string;
  /** The naming-rule class its tags belong to. */
  readonly objectClass: NamingClass;
  list(doc: CadDocument): readonly TaggedObject[];
  /** The id of the object `reference` (an id or a tag) names, or undefined. */
  find(doc: CadDocument, reference: string): string | undefined;
  /** Writes the renames (all or nothing); a text says why it cannot. */
  rename(
    doc: CadDocument,
    renames: ReadonlyArray<TaggedObject & { readonly from: string }>,
    ctx: ExecutionContext | undefined,
  ): CadDocument | string;
}

const targets = new Map<string, TagTarget>();

export function registerTagTarget(target: TagTarget): void {
  targets.set(target.kind, target);
}

export const tagTargets = (): readonly TagTarget[] => [...targets.values()];
export const tagTarget = (kind: string): TagTarget | undefined => targets.get(kind);

/** Every tag in use by an object of naming class `objectClass`. */
export const tagsOfClass = (doc: CadDocument, objectClass: NamingClass): string[] =>
  tagTargets()
    .filter((target) => target.objectClass === objectClass)
    .flatMap((target) => target.list(doc).map((object) => object.tag));
