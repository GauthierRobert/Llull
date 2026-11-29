/**
 * Taking members out of instance arrays (VIS1-3): the one place that writes `InstanceArray.omitted` for delete / move / detach.
 * @invariant removal is a TOMBSTONE: the table bytes, `count` and every other member index stay, so `<arrayId>#<i>` in recorded step params and in review
 *   refs stays valid across replay, suppress / delete / reorder / edit of an earlier step; every reader skips omitted rows (`omittedMembers`).
 *   An array whose members are all omitted is removed. A removed member's ref in selection / review is dropped (delete) or replaced by the id of the
 *   instance it became (detach / move); `clashKey` sides are rewritten the same way
 */

import { nextId } from '../../lib/id';
import { decodedTransforms, isLiveMember, memberAsInstance } from '../../geometry/instanceArrays';
import { instanceMemberId, parseInstanceMemberId, type InstanceArray } from '../../model/instanceArray';
import type { ReviewIssue, ReviewModel, Viewpoint } from '../../model/review';
import type { CadDocument, InstanceEntity } from '../../model/types';
import { withEntities } from '../entity/entityOps';

/** Member indices (sorted, de-duplicated, live members of a decodable array) per array id. */
export type MemberRemoval = ReadonlyMap<string, readonly number[]>;

/** `ids` split into stored entities and live member references of existing arrays (`unknown`: neither, or an omitted / out-of-range / undecodable member). */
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
    const array =
      member === null || !Object.hasOwn(doc.instanceArrays ?? {}, member.arrayId) ? undefined : doc.instanceArrays?.[member.arrayId];
    if (member === null || array === undefined || !isLiveMember(array, member.index) || decodedTransforms(array) === null) {
      unknown.push(id);
      continue;
    }
    grouped.set(member.arrayId, (grouped.get(member.arrayId) ?? new Set<number>()).add(member.index));
  }
  const members = new Map([...grouped].map(([arrayId, indices]): [string, number[]] => [arrayId, [...indices].sort((a, b) => a - b)]));
  return { entityIds, members, unknown };
}

/** Removed member ref -> the id it continues under (a detached instance), or null when it ceased to exist. */
type Successors = ReadonlyMap<string, string | null>;

/** `ids` with the refs of removed members replaced by their successor (null: dropped); everything else is kept. */
function remapRefs(ids: readonly string[], successors: Successors): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const next = successors.get(id);
    if (next === undefined) out.push(id);
    else if (next !== null) out.push(next);
  }
  return out;
}

/** `clash:<a>,<b>|<kind>` with removed sides rewritten (and re-sorted); undefined when a side ceased to exist; other keys unchanged. */
function remapClashKey(key: string, successors: Successors): string | undefined {
  const bar = key.lastIndexOf('|');
  if (!key.startsWith('clash:') || bar < 0) return key;
  const sides = key.slice('clash:'.length, bar).split(',');
  if (sides.length !== 2) return key;
  const mapped = sides.map((side) => (successors.has(side) ? successors.get(side) : side));
  if (mapped.some((side) => side === null || side === undefined)) return undefined;
  return `clash:${(mapped as string[]).sort().join(',')}${key.slice(bar)}`;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

/** `viewpoint` with its refs remapped; the same object when none changes (a signed or exported record stays byte-identical). */
function remapViewpoint(viewpoint: Viewpoint, successors: Successors): Viewpoint {
  const { selection, visibility } = viewpoint;
  const nextSelection = selection === undefined ? undefined : remapRefs(selection, successors);
  const nextExceptions = visibility === undefined ? undefined : remapRefs(visibility.exceptions, successors);
  const selectionSame = selection === undefined || sameList(selection, nextSelection ?? []);
  const exceptionsSame = visibility === undefined || sameList(visibility.exceptions, nextExceptions ?? []);
  if (selectionSame && exceptionsSame) return viewpoint;
  return {
    ...viewpoint,
    ...(selectionSame || nextSelection === undefined ? {} : { selection: nextSelection }),
    ...(exceptionsSame || visibility === undefined || nextExceptions === undefined
      ? {}
      : { visibility: { ...visibility, exceptions: nextExceptions } }),
  };
}

/** `issue` with its refs and `clashKey` remapped (same key order); the same object when nothing changes. */
function remapIssue(issue: ReviewIssue, successors: Successors): ReviewIssue {
  const entityIds = remapRefs(issue.entityIds, successors);
  const key = issue.clashKey === undefined ? undefined : remapClashKey(issue.clashKey, successors);
  if (sameList(issue.entityIds, entityIds) && key === issue.clashKey) return issue;
  const { clashKey: _dropped, ...rest } = issue;
  void _dropped;
  if (key === undefined) return { ...rest, entityIds };
  return { ...issue, entityIds, clashKey: key };
}

function remapReview(review: ReviewModel, successors: Successors): ReviewModel {
  const viewpoints = Object.fromEntries(
    Object.entries(review.viewpoints).map(([id, viewpoint]) => [id, remapViewpoint(viewpoint, successors)]),
  );
  const issues = Object.fromEntries(Object.entries(review.issues).map(([id, issue]) => [id, remapIssue(issue, successors)]));
  return { ...review, viewpoints, issues };
}

/** `array` with `indices` added to its omitted set (table, count and the other members unchanged). */
function withOmitted(array: InstanceArray, indices: readonly number[]): InstanceArray {
  return { ...array, omitted: [...new Set([...(array.omitted ?? []), ...indices])].sort((a, b) => a - b) };
}

/**
 * `doc` with the `removal` members tombstoned; an array left with no live member is removed (and `instanceArrays` with it when it was the last one).
 * References in selection and review are rewritten through `successors` (default: every removed ref ceases to exist).
 * @invariant pure; arrays outside `removal` keep their record object (decode memo and `is pure` sharing)
 */
export function withoutMembers(doc: CadDocument, removal: MemberRemoval, successors: Successors = new Map()): CadDocument {
  if (removal.size === 0) return doc;
  const arrays = { ...doc.instanceArrays };
  const gone = new Map(successors);
  for (const [arrayId, indices] of removal) {
    const array = arrays[arrayId];
    if (array === undefined) continue;
    for (const index of indices) if (!gone.has(instanceMemberId(arrayId, index))) gone.set(instanceMemberId(arrayId, index), null);
    const next = withOmitted(array, indices);
    if ((next.omitted?.length ?? 0) >= array.count) delete arrays[arrayId];
    else arrays[arrayId] = next;
  }
  const { instanceArrays: _before, ...rest } = doc;
  void _before;
  return {
    ...rest,
    ...(Object.keys(arrays).length === 0 ? {} : { instanceArrays: arrays }),
    selection: remapRefs(doc.selection, gone),
    ...(doc.review === undefined ? {} : { review: remapReview(doc.review, gone) }),
  };
}

/** Deletes the `removal` members (tombstones); the ids of the arrays touched. */
export function deleteMembers(doc: CadDocument, removal: MemberRemoval): { readonly document: CadDocument; readonly arrayIds: string[] } {
  return { document: withoutMembers(doc, removal), arrayIds: [...removal.keys()] };
}

/**
 * Promotes the `removal` members to ordinary instances (`instance-<step>.<k>`, ascending array then member order, appended to `order`) with the member's
 * world transform, scale, layer, colour and material, and tombstones the rows; refs to a member now name its instance.
 */
export function detachMembers(
  doc: CadDocument,
  removal: MemberRemoval,
): { readonly document: CadDocument; readonly ids: string[]; readonly arrayIds: string[] } {
  const instances: InstanceEntity[] = [];
  const successors = new Map<string, string | null>();
  for (const [arrayId, indices] of removal) {
    const array = doc.instanceArrays?.[arrayId];
    if (array === undefined) continue;
    for (const index of indices) {
      const member = memberAsInstance(array, index);
      if (member === null) continue;
      const instance = { ...member, id: nextId('instance') };
      instances.push(instance);
      successors.set(member.id, instance.id);
    }
  }
  const document = withEntities(withoutMembers(doc, removal, successors), instances);
  return { document, ids: instances.map((instance) => instance.id), arrayIds: [...removal.keys()] };
}

/**
 * Ordinary instances copying the `removal` members (`instance-<step>.<k>`, ascending array then member order) at the member's world transform;
 * the document is unchanged (no tombstone, arrays untouched). The caller places them with `withEntities`.
 */
export function copyMembers(doc: CadDocument, removal: MemberRemoval): InstanceEntity[] {
  const copies: InstanceEntity[] = [];
  for (const [arrayId, indices] of removal) {
    const array = doc.instanceArrays?.[arrayId];
    if (array === undefined) continue;
    for (const index of indices) {
      const member = memberAsInstance(array, index);
      if (member !== null) copies.push({ ...member, id: nextId('instance') });
    }
  }
  return copies;
}
