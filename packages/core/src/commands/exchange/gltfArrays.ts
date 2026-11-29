/**
 * Instance arrays as EXT_mesh_gpu_instancing buckets (export_gltf instancing "gpu"): one bucket per (array, child solid of its component), drawn by ONE glTF
 * node whose TRANSLATION / ROTATION / SCALE accessors come straight from the packed transform table (shared by the nodes of one array), without an Entity per member.
 * @invariant a bucket's instance order is the order of the member indices, its ids are the member references `<arrayId>#<i>`; a bucket places the same triangles
 *   as the expanded member (`memberAsInstance`) would
 */

import { instanceMemberId, type InstanceArray } from '../../model/instanceArray';
import type { CadDocument } from '../../model/types';
import { faceColorsOf } from '../../geometry/faceColors';
import { arrayPrototypeInstance, decodedTransforms, memberPlacement } from '../../geometry/instanceArrays';
import type { MemberSelection } from './arrayMembers';
import { InstanceTransforms } from './gltfInstancing';
import { appearanceOf, partsOfSolid, type InstanceBucket } from './gltfScene';

const UNIT: readonly [number, number, number] = [1, 1, 1];

/** An array a bucket can draw: every scale component is finite and positive (a mirroring or zero scale is expanded member by member instead). */
export const bucketable = (array: InstanceArray): boolean => (array.scale ?? UNIT).every((c) => Number.isFinite(c) && c > 0);

/** `doc` with the first member of each covered array added (the prototype probe: read with `collectExportParts` for unreadable assets, `withFullResolution` for full-resolution components). */
export function withPrototypeProbes(
  doc: CadDocument,
  covered: ReadonlyMap<InstanceArray, MemberSelection>,
): { readonly doc: CadDocument; readonly ids: string[] } {
  const entities = { ...doc.entities };
  const ids: string[] = [];
  for (const array of covered.keys()) {
    const first = arrayPrototypeInstance(array);
    if (first === null) continue;
    entities[first.id] = first;
    ids.push(first.id);
  }
  return { doc: { ...doc, entities }, ids };
}

/**
 * Buckets of `covered` (member indices per array, in index order); `doc` carries the components at full resolution (`withPrototypeProbes` + `withFullResolution`).
 * @failure an array whose component is gone or empty gives no bucket
 */
export function arrayBuckets(doc: CadDocument, covered: ReadonlyMap<InstanceArray, MemberSelection>): InstanceBucket[] {
  const buckets: InstanceBucket[] = [];
  for (const [array, selection] of covered) {
    const table = decodedTransforms(array);
    const component = doc.components[array.componentId];
    if (table === null || component === undefined || component.order.length === 0) continue;
    // one id list and one TRS table per array, shared by the buckets of all its component children (the writer shares the accessors)
    const ids: string[] = [];
    const transforms = new InstanceTransforms();
    for (const index of selection.indices()) {
      const { position, rotation } = memberPlacement(table, index);
      ids.push(instanceMemberId(array.id, index));
      transforms.add(position, rotation, array.scale ?? UNIT);
    }
    for (const childId of component.order) {
      const child = component.entities[childId];
      if (child === undefined) continue;
      const name = `${array.name}/${child.name ?? child.id}`;
      for (const part of partsOfSolid(name, ids[0] ?? array.id, child, appearanceOf(doc, child, array.materialId)))
        buckets.push({ part, entityIds: ids, transforms });
    }
  }
  return buckets;
}

/** Instances one member of `array` writes as buckets: one per child solid of its component, a face-coloured child one per colour group (distinct colours plus the uncoloured rest). */
export function bucketLoad(doc: CadDocument, array: InstanceArray): number {
  const component = doc.components[array.componentId];
  if (component === undefined) return 0;
  return component.order.reduce((sum, id) => {
    const child = component.entities[id];
    if (child === undefined) return sum;
    const colors = faceColorsOf(child);
    return sum + (colors === undefined ? 1 : new Set(colors.map((entry) => entry.color)).size + 1);
  }, 0);
}
