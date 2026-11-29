/** Private-library provenance (PHY-11 FR-CRP-20, VC-CRP-66; 08 TR-MAT-31/32): the one rule for "these values must not leave the record", shared by core exporters and domain plugins. Scope: creep laws only (FR-CRP-20); other property values of a private record are not covered here. */

import type { LibraryRef, MaterialRecordInfo } from './materialLibrary';
import type { CadDocument } from './types';

/** Where a private law came from: the library pin, or the record itself when a licensed record has no pin. */
export type PrivateLibrary =
  | {
      readonly kind: 'library';
      readonly libraryId: string;
      readonly version: string;
      readonly sha256: string;
      readonly storage: 'private' | 'undeclared';
      readonly licence: string;
      readonly title?: string;
    }
  | { readonly kind: 'record'; readonly recordId: string; readonly storage: 'undeclared'; readonly licence: string };

/** Short provenance label: `library 'x'` or `record 'y'`. */
export const privateLabel = (library: PrivateLibrary): string =>
  library.kind === 'library' ? `library '${library.libraryId}'` : `record '${library.recordId}'`;

export function libraryFrom(doc: CadDocument, record: MaterialRecordInfo, ref: LibraryRef): PrivateLibrary {
  const entry = doc.materialLibraries?.[ref.libraryId];
  return {
    kind: 'library',
    libraryId: ref.libraryId,
    version: ref.version,
    sha256: ref.sha256,
    storage: entry === undefined ? 'undeclared' : 'private',
    licence: entry?.licence ?? record.licence,
    ...(entry !== undefined ? { title: entry.title } : {}),
  };
}

/**
 * The provenance of `materialId`'s values when they must not leave the record: a `libraryRef` that does not resolve to a declared embedded
 * library (the TR-MAT-31 stub rule, fail-closed), or a `licensed-no-redistribution` record or library (TR-MAT-32), pinned or not; null otherwise.
 * @invariant fails closed: a pin to an undeclared library, or a licensed record without a pin, counts as private
 */
export function privateLibraryOf(doc: CadDocument, materialId: string): PrivateLibrary | null {
  const record = Object.hasOwn(doc.materials, materialId) ? doc.materials[materialId]?.record : undefined;
  if (record === undefined) return null;
  const ref = record.libraryRef;
  const entry = ref === undefined ? undefined : doc.materialLibraries?.[ref.libraryId];
  const licensed = record.licence === 'licensed-no-redistribution' || entry?.licence === 'licensed-no-redistribution';
  if (ref === undefined) return licensed ? { kind: 'record', recordId: record.id, storage: 'undeclared', licence: record.licence } : null;
  return entry?.storage === 'embedded' && !licensed ? null : libraryFrom(doc, record, ref);
}
