/** Where the codes of a select list are used: the plant object properties of classes whose `selectList` names it. */

import { resolvedOrNull } from './classes';
import type { PlantDataModel } from './model';

/** The plant objects whose property holds code `code` of list `listId` (one entry per object and property). */
export function usesOfCode(
  data: PlantDataModel,
  listId: string,
  code: string,
): Array<{ readonly objectId: string; readonly tag: string; readonly property: string }> {
  const uses: Array<{ objectId: string; tag: string; property: string }> = [];
  for (const id of data.objectOrder) {
    const object = Object.hasOwn(data.objects, id) ? data.objects[id] : undefined;
    const resolved = object === undefined ? null : resolvedOrNull(data, object.className);
    if (object === undefined || resolved === null) continue;
    for (const definition of resolved.properties)
      if (definition.selectList === listId && object.properties[definition.name] === code)
        uses.push({ objectId: id, tag: object.tag, property: definition.name });
  }
  return uses;
}
