/**
 * Dimension refs name polyline vertices / edges by index, so a command that renumbers them must remap the refs in the same pure result
 * (EN5): shifted vertices keep their dimension (index ± k); a removed vertex or edge gets an out-of-range index, so the dimension falls back
 * to its stored anchors and is reported broken (`check_dimensions`).
 */

import type { CadDocument, DimensionEntity } from '../../model/types';
import { MAX_DIMENSION_REF_INDEX, type DimensionRef } from '../../model/dimensionRef';
import { replaceEntitiesById } from '../entity/entityOps';

/** How one renumbering step maps a vertex / edge index (edge i joins vertex i to i + 1); null = that vertex / edge no longer exists. */
export interface IndexRemap {
  vertex: (index: number) => number | null;
  edge: (index: number) => number | null;
}

/** `edit_vertices` insert after `after`: later vertices shift up; the split edge keeps its number, later edges shift up. */
export const insertRemap = (after: number): IndexRemap => ({
  vertex: (i) => (i > after ? i + 1 : i),
  edge: (i) => (i > after ? i + 1 : i),
});

/** `edit_vertices` delete of vertex `at` in a shape with `count` vertices: the vertex and the two edges that touched it are gone. */
export const deleteRemap = (at: number, count: number, closed: boolean): IndexRemap => ({
  vertex: (i) => (i === at ? null : i > at ? i - 1 : i),
  edge: (i) => {
    const touches = i === at || (closed ? (i + 1) % count === at : i + 1 === at);
    return touches ? null : i > at ? i - 1 : i;
  },
});

/** `fillet_2d` / `chamfer_2d` at vertex `at` (replaced by two points): that vertex is gone, later ones shift up, edges from `at` on shift up. */
export const cornerRemap = (at: number): IndexRemap => ({
  vertex: (i) => (i === at ? null : i > at ? i + 1 : i),
  edge: (i) => (i >= at ? i + 1 : i),
});

export interface RemapOutcome {
  document: CadDocument;
  /** Dimensions whose refs changed index. */
  remapped: string[];
  /** Dimensions that lost a vertex / edge ref (now broken, drawing their anchors). */
  broken: string[];
}

function remapRef(ref: DimensionRef, steps: readonly IndexRemap[]): { ref: DimensionRef; lost: boolean } {
  if (ref.index === undefined || ref.index >= MAX_DIMENSION_REF_INDEX || (ref.feature !== 'vertex' && ref.feature !== 'edge'))
    return { ref, lost: false };
  let index: number | null = ref.index;
  for (const step of steps) {
    index = index === null ? null : ref.feature === 'vertex' ? step.vertex(index) : step.edge(index);
    if (index === null) break;
  }
  if (index === null) return { ref: { ...ref, index: MAX_DIMENSION_REF_INDEX }, lost: true };
  return { ref: index === ref.index ? ref : { ...ref, index }, lost: false };
}

/**
 * `doc` with the vertex / edge refs of every dimension on `entityId` remapped through `steps` (applied in order).
 * @invariant pure; a document with no such dimension is returned as is
 */
export function remapDimensionRefs(doc: CadDocument, entityId: string, steps: readonly IndexRemap[]): RemapOutcome {
  const remapped: string[] = [];
  const broken: string[] = [];
  const updated: DimensionEntity[] = [];
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity?.kind !== 'dimension' || entity.refs === undefined) continue;
    const results = entity.refs.map((ref) => (ref.entityId === entityId ? remapRef(ref, steps) : { ref, lost: false }));
    if (results.every((result, i) => result.ref === entity.refs?.[i])) continue;
    updated.push({ ...entity, refs: results.map((result) => result.ref) });
    (results.some((result) => result.lost) ? broken : remapped).push(id);
  }
  return { document: updated.length === 0 ? doc : replaceEntitiesById(doc, updated), remapped, broken };
}

/** Sentence for a command summary: which dimensions were re-pointed and which lost their vertex; empty when none. */
export function remapNote(outcome: RemapOutcome): string {
  const parts = [
    outcome.remapped.length === 0 ? '' : `Dimension(s) ${outcome.remapped.join(', ')} follow the renumbered vertices.`,
    outcome.broken.length === 0
      ? ''
      : `Dimension(s) ${outcome.broken.join(', ')} lost their vertex / edge reference: broken, drawing the last stored points (associate_dimension to repair).`,
  ].filter((part) => part !== '');
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`;
}

/** Sentence naming the dimensions of `doc` that reference any entity in `removed` (they survive the delete and are now broken); empty when none. */
export function brokenByDeleteNote(doc: CadDocument, removed: ReadonlySet<string>): string {
  const hit = doc.order.filter((id) => {
    const entity = doc.entities[id];
    return entity?.kind === 'dimension' && !removed.has(id) && entity.entityIds.some((refId) => removed.has(refId));
  });
  return hit.length === 0
    ? ''
    : ` Dimension(s) ${hit.join(', ')} lost a reference: broken (a dimension with stored points keeps drawing them; check_dimensions, associate_dimension / dissociate_dimension).`;
}
