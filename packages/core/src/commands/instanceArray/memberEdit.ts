/**
 * Taking members out of instance arrays (VIS1-3): the one place that rewrites an array's packed table for delete / move / detach.
 * @invariant the table is re-packed WITHOUT the removed rows, so every reader (planScene, exports, clash, BOM, render, viewport) keeps iterating `0..count`
 *   unchanged; the members after a removed row move up, and every stored member reference of the document (selection, review viewpoints and issues)
 *   is remapped in the same step so none dangles or names another member
 */

import { float64ToBase64 } from '../../lib/float64Base64';
import { nextId } from '../../lib/id';
import { decodedTransforms, memberAsInstance } from '../../geometry/instanceArrays';
import { INSTANCE_STRIDE, instanceMemberId, parseInstanceMemberId, type InstanceArray } from '../../model/instanceArray';
import type { ReviewModel } from '../../model/review';
import type { CadDocument, InstanceEntity } from '../../model/types';
import { withEntities } from '../entity/entityOps';

/** Member indices (sorted, de-duplicated, in range of a decodable array) per array id. */
export type MemberRemoval = ReadonlyMap<string, readonly number[]>;

/** `ids` split into stored entities and member references of existing arrays (`unknown`: neither, or a member index out of range / of an undecodable array). */
export function splitMemberRefs(
  doc: CadDocument,
  ids: readonly string[],
): { readonly entityIds: string[]; readonly members: MemberRemoval; readonly unknown: string[] } {
  const entityIds: string[] = [];
  const unknown: string[] = [];
  const grouped = new Map<string, Set<number>>();
  for (const id of new Set(ids)) {
    if (Object.hasOwn(doc.entities, id)) {
      entityIds.push(id);
      continue;
    }
    const member = parseInstanceMemberId(id);
    const array = member === null ? undefined : doc.instanceArrays?.[member.arrayId];
    if (member === null || array === undefined || member.index >= array.count || decodedTransforms(array) === null) {
      unknown.push(id);
      continue;
    }
    grouped.set(member.arrayId, (grouped.get(member.arrayId) ?? new Set<number>()).add(member.index));
  }
  const members = new Map([...grouped].map(([arrayId, indices]): [string, number[]] => [arrayId, [...indices].sort((a, b) => a - b)]));
  return { entityIds, members, unknown };
}

/** Old member index -> new index of the rows that stay (`removed` rows are absent). */
function survivors(count: number, removed: ReadonlySet<number>): Map<number, number> {
  const kept = new Map<number, number>();
  for (let index = 0; index < count; index++) if (!removed.has(index)) kept.set(index, kept.size);
  return kept;
}

function repack(array: InstanceArray, table: Float64Array, kept: ReadonlyMap<number, number>): InstanceArray {
  const next = new Float64Array(kept.size * INSTANCE_STRIDE);
  for (const [from, to] of kept) next.set(table.subarray(from * INSTANCE_STRIDE, (from + 1) * INSTANCE_STRIDE), to * INSTANCE_STRIDE);
  return { ...array, count: kept.size, transforms: float64ToBase64(next) };
}

type Remaps = ReadonlyMap<string, ReadonlyMap<number, number>>;

/** `ids` with member references remapped through `remaps` (a removed row is dropped); real entity ids and other arrays are untouched. */
function remapRefs(entities: CadDocument['entities'], ids: readonly string[], remaps: Remaps): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const member = Object.hasOwn(entities, id) ? null : parseInstanceMemberId(id);
    const remap = member === null ? undefined : remaps.get(member.arrayId);
    if (member === null || remap === undefined) out.push(id);
    else {
      const index = remap.get(member.index);
      if (index !== undefined) out.push(instanceMemberId(member.arrayId, index));
    }
  }
  return out;
}

function remapReview(review: ReviewModel, entities: CadDocument['entities'], remaps: Remaps): ReviewModel {
  const viewpoints = Object.fromEntries(
    Object.entries(review.viewpoints).map(([id, viewpoint]) => {
      const { selection, visibility } = viewpoint;
      return [
        id,
        {
          ...viewpoint,
          ...(selection === undefined ? {} : { selection: remapRefs(entities, selection, remaps) }),
          ...(visibility === undefined
            ? {}
            : { visibility: { ...visibility, exceptions: remapRefs(entities, visibility.exceptions, remaps) } }),
        },
      ];
    }),
  );
  const issues = Object.fromEntries(
    Object.entries(review.issues).map(([id, issue]) => [id, { ...issue, entityIds: remapRefs(entities, issue.entityIds, remaps) }]),
  );
  return { ...review, viewpoints, issues };
}

/**
 * `doc` without the `removal` members, and the removed members as unplaced-id `InstanceEntity` records (`id` = the old member reference).
 * An array left empty is removed (and `instanceArrays` with it when it was the last one).
 * @invariant pure; arrays outside `removal` keep their record object (decode memo and `is pure` sharing)
 */
export function withoutMembers(
  doc: CadDocument,
  removal: MemberRemoval,
): { readonly document: CadDocument; readonly removed: InstanceEntity[] } {
  const arrays = { ...doc.instanceArrays };
  const remaps = new Map<string, Map<number, number>>();
  const removed: InstanceEntity[] = [];
  for (const [arrayId, indices] of removal) {
    const array = arrays[arrayId];
    const table = array === undefined ? null : decodedTransforms(array);
    if (array === undefined || table === null) continue;
    for (const index of indices) {
      const member = memberAsInstance(array, index);
      if (member !== null) removed.push(member);
    }
    const kept = survivors(array.count, new Set(indices));
    remaps.set(arrayId, kept);
    if (kept.size === 0) delete arrays[arrayId];
    else arrays[arrayId] = repack(array, table, kept);
  }
  const { instanceArrays: _before, ...rest } = doc;
  void _before;
  const review = doc.review === undefined ? {} : { review: remapReview(doc.review, doc.entities, remaps) };
  const document: CadDocument = {
    ...rest,
    ...(Object.keys(arrays).length === 0 ? {} : { instanceArrays: arrays }),
    selection: remapRefs(doc.entities, doc.selection, remaps),
    ...review,
  };
  return { document, removed };
}

/** `removed` members turned into ordinary instances with step-scoped ids (`instance-<step>.<k>`), appended to the order; returns their ids. */
export function withDetachedInstances(
  doc: CadDocument,
  removed: readonly InstanceEntity[],
): { readonly document: CadDocument; readonly ids: string[] } {
  const instances = removed.map((member): InstanceEntity => ({ ...member, id: nextId('instance') }));
  return { document: withEntities(doc, instances), ids: instances.map((instance) => instance.id) };
}
