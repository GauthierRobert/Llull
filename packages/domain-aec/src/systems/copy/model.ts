/** `doc.systems.copy` (S3P-CPY-03): linked copies. A replica of an equipment follows its source: its body, nozzles and template are taken from the source again whenever the source changes; its place, tag and orientation stay its own. */

import type { CadDocument } from '@core/model/types';

export interface CopyLink {
  /** Id of the link: the replica's element id (a replica has at most one source). */
  readonly id: string;
  readonly sourceId: string;
  readonly replicaId: string;
  /** Local axis the replica's frame was flipped along relative to the source (mirror), null for a plain copy. */
  readonly flip: 'x' | 'y' | null;
  /** Hash of the source body the replica was last synchronised with. */
  readonly signature: string;
}

export interface CopySlice {
  readonly version: 1;
  readonly links: Readonly<Record<string, CopyLink>>;
  readonly linkOrder: readonly string[];
}

export const EMPTY_COPY: CopySlice = { version: 1, links: {}, linkOrder: [] };

export const getCopy = (doc: Pick<CadDocument, 'systems'>): CopySlice => doc.systems?.copy ?? EMPTY_COPY;

export const withCopy = (doc: CadDocument, copy: CopySlice): CadDocument => ({ ...doc, systems: { ...doc.systems, copy } });
