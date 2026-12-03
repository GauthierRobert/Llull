/** `doc.systems.copy` (S3P-CPY-03): linked copies. A replica follows its source: an equipment takes body, nozzles and template again, a run its route, a support its position and template, whenever the source changes; ids, tags and the references of the replica stay its own. */

import type { CadDocument } from '@core/model/types';
import type { TransformSpec } from './transform';

export interface CopyLink {
  /** Id of the link: the replica's id (a replica has at most one source). */
  readonly id: string;
  /** Copy behaviour kind of the linked objects (`equipment`, `run`, `support`). */
  readonly kind: string;
  /** The transform that made the replica (re-applied when the source changes). */
  readonly transform: TransformSpec;
  readonly sourceId: string;
  readonly replicaId: string;
  /** Local axis the replica's frame was flipped along relative to the source (mirror), null for a plain copy. */
  readonly flip: 'x' | 'y' | null;
  /** Hash of the source body the replica was last synchronised with. */
  readonly signature: string;
  /** True while the replica cannot follow its source (its anchors no longer match the source's transformed route); cleared when it syncs. */
  readonly pending?: true;
}

export interface CopySlice {
  readonly version: 1;
  readonly links: Readonly<Record<string, CopyLink>>;
  readonly linkOrder: readonly string[];
}

export const EMPTY_COPY: CopySlice = { version: 1, links: {}, linkOrder: [] };

export const getCopy = (doc: Pick<CadDocument, 'systems'>): CopySlice => doc.systems?.copy ?? EMPTY_COPY;

export const withCopy = (doc: CadDocument, copy: CopySlice): CadDocument => ({ ...doc, systems: { ...doc.systems, copy } });
