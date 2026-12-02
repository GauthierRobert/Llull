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
  /** Edge numbers that keep their number but now cover only part of the old edge (an inserted vertex split it). */
  resized?: (index: number) => boolean;
}

/** `edit_vertices` insert after `after`: later vertices shift up; the split edge keeps its number, later edges shift up. */
export const insertRemap = (after: number): IndexRemap => ({
  vertex: (i) => (i > after ? i + 1 : i),
  edge: (i) => (i > after ? i + 1 : i),
  resized: (i) => i === after,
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
  /** Subset of `remapped`: an edge ref whose edge was split in two, so it now measures half of what it did. */
  resized: string[];
}

interface RefOutcome {
  ref: DimensionRef;
  lost: boolean;
  resized: boolean;
}

function remapRef(ref: DimensionRef, steps: readonly IndexRemap[]): RefOutcome {
  if (ref.index === undefined || ref.index >= MAX_DIMENSION_REF_INDEX || (ref.feature !== 'vertex' && ref.feature !== 'edge'))
    return { ref, lost: false, resized: false };
  let index: number | null = ref.index;
  let resized = false;
  for (const step of steps) {
    if (index === null) break;
    resized = resized || (ref.feature === 'edge' && step.resized?.(index) === true);
    index = ref.feature === 'vertex' ? step.vertex(index) : step.edge(index);
  }
  if (index === null) return { ref: { ...ref, index: MAX_DIMENSION_REF_INDEX }, lost: true, resized: false };
  return { ref: index === ref.index ? ref : { ...ref, index }, lost: false, resized };
}

/**
 * `doc` with the vertex / edge refs of every dimension on `entityId` remapped through `steps` (applied in order).
 * @invariant pure; a document with no such dimension is returned as is
 */
export function remapDimensionRefs(doc: CadDocument, entityId: string, steps: readonly IndexRemap[]): RemapOutcome {
  const remapped: string[] = [];
  const broken: string[] = [];
  const resized: string[] = [];
  const updated: DimensionEntity[] = [];
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity?.kind !== 'dimension' || entity.refs === undefined) continue;
    const results = entity.refs.map((ref) => (ref.entityId === entityId ? remapRef(ref, steps) : { ref, lost: false, resized: false }));
    if (results.every((result, i) => result.ref === entity.refs?.[i])) continue;
    updated.push({ ...entity, refs: results.map((result) => result.ref) });
    (results.some((result) => result.lost) ? broken : remapped).push(id);
    if (results.some((result) => result.resized)) resized.push(id);
  }
  return { document: updated.length === 0 ? doc : replaceEntitiesById(doc, updated), remapped, broken, resized };
}

/** Sentence for a command summary: which dimensions were re-pointed and which lost their vertex; empty when none. */
export function remapNote(outcome: RemapOutcome): string {
  const parts = [
    outcome.remapped.length === 0 ? '' : `Dimension(s) ${outcome.remapped.join(', ')} follow the renumbered vertices.`,
    outcome.broken.length === 0
      ? ''
      : `Dimension(s) ${outcome.broken.join(', ')} lost their vertex / edge reference: broken, drawing the last stored points (associate_dimension to repair).`,
    outcome.resized.length === 0
      ? ''
      : `Dimension(s) ${outcome.resized.join(', ')} reference an edge that was split: they now measure only its first part (associate_dimension to re-pick).`,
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

/** The ref that replaces `ref` after its entity is replaced by other entities, or null when it has no counterpart (it stays on the removed entity: broken). */
export type Repoint = (ref: DimensionRef) => DimensionRef | null;

/**
 * `doc` with every ref to `fromId` replaced through `repoint` (entityIds follow); refs with no counterpart stay and break with the removed entity.
 * @invariant pure; dimensions without refs (whole-entity) are not touched
 */
export function repointDimensionRefs(doc: CadDocument, fromId: string, repoint: Repoint): RemapOutcome {
  const remapped: string[] = [];
  const broken: string[] = [];
  const updated: DimensionEntity[] = [];
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity?.kind !== 'dimension' || entity.refs === undefined || !entity.refs.some((ref) => ref.entityId === fromId)) continue;
    const results = entity.refs.map((ref) => (ref.entityId === fromId ? repoint(ref) : ref));
    const refs = results.map((result, i) => result ?? (entity.refs as readonly DimensionRef[])[i]) as DimensionRef[];
    updated.push({ ...entity, refs, entityIds: refs.map((ref) => ref.entityId) });
    (results.includes(null) ? broken : remapped).push(id);
  }
  return { document: updated.length === 0 ? doc : replaceEntitiesById(doc, updated), remapped, broken, resized: [] };
}

/**
 * Repoint for `explode_polyline` into line entities `lineIds` (slot i = segment i, joining vertex i to i + 1; the closing segment of a
 * closed polyline is last; null = a zero-length segment that became no line): vertex i -> start of the first line from segment i on (a
 * zero-length segment starts where the next one does; the last vertex of an open polyline -> end of the last line); start / end follow the
 * first / last vertex; edge i -> segment i itself (none for a zero-length one). Anything else (out-of-range index, centre) has no counterpart.
 */
export function explodeRepoint(lineIds: readonly (string | null)[], vertexCount: number): Repoint {
  const lines = lineIds.filter((line): line is string => line !== null);
  const vertex = (index: number | undefined): DimensionRef | null => {
    if (index === undefined || index < 0 || index >= vertexCount) return null;
    const start = lineIds.slice(index).find((line): line is string => line !== null);
    if (start !== undefined) return { entityId: start, feature: 'start' };
    const last = lines[lines.length - 1];
    return last === undefined ? null : { entityId: last, feature: 'end' };
  };
  return (ref) => {
    switch (ref.feature) {
      case 'vertex':
        return vertex(ref.index);
      case 'start':
        return vertex(0);
      case 'end':
        return vertex(vertexCount - 1);
      case 'edge': {
        const line = lineIds[ref.index ?? -1];
        return line === undefined || line === null ? null : { entityId: line, feature: 'self' };
      }
      default:
        return null;
    }
  };
}

/** Sentence for move / rotate summaries: dimensions among `ids` that still follow their references (moving them changes nothing visible); empty when none. */
export function followsReferencesNote(doc: CadDocument, ids: readonly string[]): string {
  const followers = ids.filter((id) => {
    const entity = doc.entities[id];
    return entity?.kind === 'dimension' && entity.entityIds.length > 0;
  });
  return followers.length === 0
    ? ''
    : ` Dimension(s) ${followers.join(', ')} follow their references; dissociate_dimension to move them freely.`;
}
