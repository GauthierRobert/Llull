/**
 * Instance arrays as a scene source for the inspection and render commands (VIS1): the union box and the members as `InstanceEntity` values,
 * both read through the decoded table (`instanceArrays.ts`), never from the packed text.
 * @invariant an array whose table does not decode contributes nothing (no throw); order = array record order, then table order
 */

import type { CadDocument, InstanceEntity } from '../model/types';
import type { Bounds } from './bounds';
import { mergeBounds } from './bounds';
import { decodedTransforms, eachMemberBounds, memberAsInstance } from './instanceArrays';

/** The union of the world boxes of every member of every array of `doc`, or null when there is no decodable member. */
export function instanceArraysBounds(doc: CadDocument): Bounds | null {
  let union: Bounds | null = null;
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    const table = decodedTransforms(array);
    if (table === null) continue;
    eachMemberBounds(doc, array, table, (_index, bounds) => {
      union = union === null ? bounds : mergeBounds(union, bounds);
    });
  }
  return union;
}

/** Members of the decodable arrays of `doc`. */
export function instanceArrayMemberCount(doc: CadDocument): number {
  let total = 0;
  for (const array of Object.values(doc.instanceArrays ?? {})) if (decodedTransforms(array) !== null) total += array.count;
  return total;
}

/** Every member of every decodable array, one `InstanceEntity` at a time (id `<arrayId>#<index>`). */
export function* eachArrayMemberInstance(doc: CadDocument): Generator<InstanceEntity> {
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    if (decodedTransforms(array) === null) continue;
    for (let index = 0; index < array.count; index++) {
      const member = memberAsInstance(array, index);
      if (member !== null) yield member;
    }
  }
}
