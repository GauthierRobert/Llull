/**
 * Instance arrays as EXT_mesh_gpu_instancing buckets (export_gltf instancing "gpu"): one bucket per (array, child solid of its component), drawn by ONE glTF
 * node whose TRANSLATION / ROTATION / SCALE accessors come straight from the packed transform table, without an Entity per member.
 * @invariant a bucket's instance order is the order of the member indices, its ids are the member references `<arrayId>#<i>`; a bucket places the same triangles
 *   as the expanded member (`memberAsInstance`) would
 */

import { INSTANCE_STRIDE, instanceMemberId, type InstanceArray } from '../../model/instanceArray';
import type { CadDocument } from '../../model/types';
import { decodedTransforms, memberAsInstance } from '../../geometry/instanceArrays';
import { InstanceTransforms } from './gltfInstancing';
import { appearanceOf, partsOfSolid, type InstanceBucket } from './gltfScene';

const UNIT: readonly [number, number, number] = [1, 1, 1];

/** An array a bucket can draw: every scale component is finite and positive (a mirroring or zero scale is expanded member by member instead). */
export const bucketable = (array: InstanceArray): boolean => (array.scale ?? UNIT).every((c) => Number.isFinite(c) && c > 0);

/** `doc` with the first member of each covered array added (the prototype probe: read with `collectExportParts` for unreadable assets, `withFullResolution` for full-resolution components). */
export function withPrototypeProbes(
  doc: CadDocument,
  covered: ReadonlyMap<InstanceArray, ReadonlySet<number>>,
): { readonly doc: CadDocument; readonly ids: string[] } {
  const entities = { ...doc.entities };
  const ids: string[] = [];
  for (const array of covered.keys()) {
    const first = memberAsInstance(array, 0);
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
export function arrayBuckets(doc: CadDocument, covered: ReadonlyMap<InstanceArray, ReadonlySet<number>>): InstanceBucket[] {
  const buckets: InstanceBucket[] = [];
  for (const [array, indices] of covered) {
    const table = decodedTransforms(array);
    const component = doc.components[array.componentId];
    if (table === null || component === undefined) continue;
    const ids = [...indices].map((index) => instanceMemberId(array.id, index));
    for (const childId of component.order) {
      const child = component.entities[childId];
      if (child === undefined) continue;
      const name = `${array.name}/${child.name ?? child.id}`;
      for (const part of partsOfSolid(name, ids[0] ?? array.id, child, appearanceOf(doc, child, array.materialId))) {
        const transforms = new InstanceTransforms();
        for (const index of indices) {
          const at = index * INSTANCE_STRIDE;
          transforms.add(
            [table[at] ?? 0, table[at + 1] ?? 0, table[at + 2] ?? 0],
            [table[at + 3] ?? 0, table[at + 4] ?? 0, table[at + 5] ?? 0],
            array.scale ?? UNIT,
          );
        }
        buckets.push({ part, entityIds: ids, transforms });
      }
    }
  }
  return buckets;
}
