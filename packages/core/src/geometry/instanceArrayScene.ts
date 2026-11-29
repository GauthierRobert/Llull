/**
 * Instance arrays as a scene source for the inspection and render commands (VIS1): the union box and the members as `InstanceEntity` values,
 * both read through the decoded table (`instanceArrays.ts`), never from the packed text.
 * @invariant an array whose table does not decode contributes nothing (no throw); order = array record order, then table order
 */

import { liveMemberCount } from '../model/instanceArray';
import type { CadDocument, InstanceEntity } from '../model/types';
import type { Bounds } from './bounds';
import { boundsOfPlacedCorners, instanceLocalCorners, mergeBounds } from './bounds';
import { decodedTransforms, eachMemberBounds, memberAsInstance } from './instanceArrays';

/**
 * The union of the world boxes of every member of every array of `doc` (after `memberView`: a hidden member does not count, a moved one counts where it
 * is), or null when there is no such member.
 * @invariant without `memberView` the fast table pass; with it one box per member from the corner set of its component (same boxes as `instanceBoundsFromDoc`)
 */
export function instanceArraysBounds(doc: CadDocument, memberView?: (member: InstanceEntity) => InstanceEntity | null): Bounds | null {
  let union: Bounds | null = null;
  const add = (bounds: Bounds): void => {
    union = union === null ? bounds : mergeBounds(union, bounds);
  };
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    const table = decodedTransforms(array);
    if (table === null) continue;
    if (memberView === undefined) {
      eachMemberBounds(doc, array, table, (_index, bounds) => add(bounds));
      continue;
    }
    const corners = instanceLocalCorners(doc, array.componentId);
    for (let index = 0; index < array.count; index++) {
      const member = memberAsInstance(array, index);
      const seen = member === null ? null : memberView(member);
      if (seen !== null) add(boundsOfPlacedCorners(corners, seen.scale ?? [1, 1, 1], seen.rotation, seen.position));
    }
  }
  return union;
}

/** Members of the decodable arrays of `doc`. */
export function instanceArrayMemberCount(doc: CadDocument): number {
  let total = 0;
  for (const array of Object.values(doc.instanceArrays ?? {})) if (decodedTransforms(array) !== null) total += liveMemberCount(array);
  return total;
}

/** Every member of every decodable array, one `InstanceEntity` at a time (id `<arrayId>#<index>`), with the id of its array. */
export function* eachArrayMemberInstance(doc: CadDocument): Generator<{ readonly arrayId: string; readonly member: InstanceEntity }> {
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    if (decodedTransforms(array) === null) continue;
    for (let index = 0; index < array.count; index++) {
      const member = memberAsInstance(array, index);
      if (member !== null) yield { arrayId: array.id, member };
    }
  }
}
