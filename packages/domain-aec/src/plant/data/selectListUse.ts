/** Where the codes of a select list are used: the plant object properties of classes whose `selectList` names it. */

import { resolvedOrNull } from './classes';
import type { PlantDataModel } from './model';

export interface CodeUse {
  readonly objectId: string;
  readonly tag: string;
  readonly property: string;
}

/** Every use of the codes of list `listId` by code, in one pass over the plant objects (a lookup per code instead of a scan per code). */
export function codeUses(data: PlantDataModel, listId: string): Map<string, CodeUse[]> {
  const uses = new Map<string, CodeUse[]>();
  for (const id of data.objectOrder) {
    const object = Object.hasOwn(data.objects, id) ? data.objects[id] : undefined;
    const resolved = object === undefined ? null : resolvedOrNull(data, object.className);
    if (object === undefined || resolved === null) continue;
    for (const definition of resolved.properties) {
      if (definition.selectList !== listId) continue;
      const value = object.properties[definition.name];
      if (typeof value === 'string')
        uses.set(value, [...(uses.get(value) ?? []), { objectId: id, tag: object.tag, property: definition.name }]);
    }
  }
  return uses;
}
