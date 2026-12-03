/**
 * The one way plant objects leave `plant.data` (unassign_plant_object, repair_integrity): the objects and their order entries go, objects that named a removed process line lose that link,
 * and the fixed select sets drop the removed members (a set member may never dangle: the file would not load).
 * @invariant pure; `detached` lists the objects that lost their line
 */

import { withoutMembers } from './filters/selectSets';
import { copyObject, type PlantDataModel, type PlantObject } from './model';

export function withoutPlantObjects(
  data: PlantDataModel,
  removed: ReadonlyMap<string, unknown>,
): { readonly data: PlantDataModel; readonly detached: string[] } {
  const detached: string[] = [];
  const objects: Record<string, PlantObject> = {};
  for (const id of data.objectOrder) {
    const object = data.objects[id] as PlantObject;
    if (removed.has(id)) continue;
    if (object.lineId !== undefined && removed.has(object.lineId)) {
      objects[id] = copyObject(object, { lineId: null });
      detached.push(id);
    } else objects[id] = object;
  }
  return {
    data: {
      ...data,
      objects,
      objectOrder: data.objectOrder.filter((id) => !removed.has(id)),
      ...(data.objectFilters === undefined ? {} : { objectFilters: withoutMembers(data.objectFilters, removed) }),
    },
    detached,
  };
}
